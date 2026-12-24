"use strict";
// Voice: the microphone, reading answers aloud, and call mode. All speech is handled by the
// app on this computer. The browser's own speech recognition is not used, because it can send
// recordings to an online service.
const Voice = (() => {
  const $ = (id) => document.getElementById(id);
  // ---- Speaking: sentences are made one after another and played without gaps
  let out = null, meter = null, queue = [], working = false, sources = new Set(), next = 0, pending = "", on = false, first = true, turn = 0, waiting = [], script = [], showText = null;
  const samples = new Uint8Array(512);
  function output() {
    if (!out) { out = new AudioContext(); meter = out.createAnalyser(); meter.fftSize = 512; meter.connect(out.destination); }
    if (out.state === "suspended") out.resume();
    return out;
  }
  const playing = () => sources.size > 0;
  function follow() { // shows the words that have been said so far
    if (!showText || !script.length) return;
    const now = out.currentTime;
    showText(script.map((s) => {
      if (now >= s.to) return s.text;
      if (now < s.from) return "";
      const upTo = Math.ceil(s.text.length * (now - s.from) / (s.to - s.from)), end = s.text.slice(upTo).search(/\s/);
      return end < 0 ? s.text : s.text.slice(0, upTo + end);
    }).join("").replace(/\*\*/g, "").trimStart());
  }
  function loudness() {
    if (!playing()) return;
    follow();
    meter.getByteTimeDomainData(samples);
    let sum = 0; for (const v of samples) sum += ((v - 128) / 128) ** 2;
    Brain.sound(Math.min(1, Math.sqrt(sum / samples.length) * 4.5));
    setTimeout(loudness, 33);
  }
  function settle() { // tells whoever waits that everything has been said
    if (working || queue.length || playing()) return;
    for (const s of script) s.to = 0; // the last words may still be a moment away
    if (script.length) follow();
    Brain.sound(0); waiting.splice(0).forEach((done) => done());
  }
  async function work() {
    if (working) return;
    working = true;
    while (queue.length) {
      const mine = turn, text = queue.shift();
      try {
        const r = await call("/api/speak", JSON.stringify({ text })), data = await r.arrayBuffer();
        if (mine !== turn || !data.byteLength) continue;
        const sound = await output().decodeAudioData(data);
        if (mine !== turn) continue;
        const s = out.createBufferSource(); s.buffer = sound; s.connect(meter);
        next = Math.max(next, out.currentTime + 0.03); s.start(next);
        script.push({ text, from: next, to: next + sound.duration }); next += sound.duration + 0.08;
        const was = playing(); sources.add(s);
        s.onended = () => { sources.delete(s); settle(); };
        if (!was) { show("speaking"); loudness(); }
      } catch (e) { queue = []; $("detail").textContent = e.message; }
    }
    working = false; settle();
  }
  function say(text) { queue.push(text); work(); }
  const Speaker = {
    begin(wanted, shown = null) { Speaker.stop(); on = wanted; first = true; script = []; showText = shown; if (on) output(); },
    text(t) {
      if (!on) return;
      pending += t;
      for (;;) { // a full sentence, or the opening clause if the first sentence is long
        const m = pending.match(/^[\s\S]*?(?:[.!?]["')]?(?:\s*\[\d+\])*(?=\s)|\n)/) || (first && pending.match(/^[\s\S]{60,}?[,;:](?=\s)/));
        if (!m) return;
        if (/(?:\b(?:Mr|Mrs|Ms|Dr|St|vs|e\.g|i\.e)|^\s*\d+)\.$/.test(m[0])) { // not the end of a sentence
          const rest = pending.slice(m[0].length), more = rest.match(/^[\s\S]*?[.!?](?=\s)/);
          if (!more) return;
          m[0] += more[0];
        }
        pending = pending.slice(m[0].length); first = false; say(m[0]);
      }
    },
    clear() { pending = ""; queue = []; script = []; turn++; if (showText) showText(""); }, // that draft won't be used
    async finish() {
      if (!on) return;
      if (pending.trim()) say(pending); pending = "";
      if (working || queue.length || playing()) await new Promise((done) => waiting.push(done));
    },
    stop() { turn++; queue = []; pending = ""; next = 0; script = []; for (const s of sources) { s.onended = null; s.stop(); } sources.clear(); settle(); },
  };

  // ---- Listening: sound goes to the app in order, and text comes back when the person pauses
  let micButton = $("mic"), mic = null, pieces = [], sending = false, fresh = true, onText = null, paused = false;
  async function openMic(gotText) {
    if (!navigator.mediaDevices) throw new Error("This window can't use a microphone.");
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (e) { throw new Error(e.name === "NotFoundError" ? "No microphone was found." : "The microphone is blocked. Allow it for this window, then try again."); }
    const ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.audioWorklet.addModule("/mic.js");
    const node = new AudioWorkletNode(ctx, "mic", { numberOfOutputs: 0 });
    ctx.createMediaStreamSource(stream).connect(node);
    mic = { stream, ctx }; pieces = []; fresh = true; onText = gotText; paused = false;
    node.port.onmessage = ({ data }) => {
      if (!mic || paused) return;
      let sum = 0; for (const v of data) sum += (v / 32768) ** 2;
      Brain.sound(Math.min(1, Math.sqrt(sum / data.length) * 6));
      pieces.push(data); send();
    };
  }
  async function send() {
    if (sending) return;
    sending = true;
    while (pieces.length && mic) {
      const batch = new Blob(pieces.splice(0)), start = fresh; fresh = false;
      try {
        const r = await (await call("/api/listen", batch, start ? { "X-Start": "1" } : {})).json();
        if (mic && !paused) { document.body.classList.toggle("talking", r.talking); if (r.text) onText(r.text); }
      } catch (e) { closeMic(); hangUp(); show("error", e.message); }
    }
    sending = false;
  }
  function pause(yes) { paused = yes; pieces = []; fresh = true; Brain.sound(0); document.body.classList.remove("talking"); }
  function closeMic() {
    if (!mic) return;
    mic.stream.getTracks().forEach((t) => t.stop()); mic.ctx.close(); mic = null; pieces = [];
    Brain.sound(0); document.body.classList.remove("talking"); micButton.setAttribute("aria-pressed", "false");
  }

  // ---- Typing by voice
  async function dictate(button, got, hint) {
    if (mic) { const same = micButton === button; closeMic(); if (!running) show("idle"); if (same) return false; }
    if (running || inCall) return false;
    try { micButton = button; await openMic(got); button.setAttribute("aria-pressed", "true"); show("listening", hint); return true; }
    catch (e) { closeMic(); show("error", e.message); return false; }
  }
  $("mic").onclick = async () => {
    const q = $("question");
    if (!await dictate($("mic"), (text) => { q.value = (q.value.trimEnd() + " " + text).trim().slice(0, q.maxLength); q.scrollTop = q.scrollHeight; }, "Say it, then press Enter to send")) q.focus();
  };

  // ---- Call mode: listen, answer aloud, listen again
  let inCall = false;
  const GREETINGS = ["Welcome back. What are we working on?", "I'm up. What do you need?", "Systems are ready. Go ahead."];
  const caption = (said) => { $("caption").textContent = said; };
  async function tell(text, more = false) { // says something that isn't an answer to a question. "more" means work goes on after it
    if (running) return;
    if (inCall) pause(true);
    await Speaker.finish(); Speaker.begin(true, inCall ? caption : null); Speaker.text(text + " "); await Speaker.finish();
    if (more) return;
    if (inCall) listenAgain(); else if (!running) show("idle");
  }
  function listenAgain() { if (inCall) { pause(false); show("listening", "Go ahead"); } }
  async function startCall(woken = false) {
    if (inCall || running) return;
    closeMic(); sleep(false); inCall = true; Bench.calling(true); document.body.classList.add("call"); $("caption").textContent = ""; show("thinking", "Connecting");
    output(); if (woken) { boot(); Bench.wake(); }
    try {
      await openMic(async (text) => {
        pause(true); $("caption").textContent = text;
        if (!await Bench.hear(text)) await ask(text, true);
        listenAgain();
      });
      if (!inCall) return closeMic();
      pause(true); Speaker.begin(true, caption); Speaker.text(woken ? GREETINGS[Math.floor(Math.random() * GREETINGS.length)] + " " : `Hey, it's ${document.title}. What's up? `); await Speaker.finish();
      listenAgain();
    } catch (e) { hangUp(); show("error", e.message); }
  }
  function hangUp() {
    if (!inCall) return;
    inCall = false; Bench.calling(false); document.body.classList.remove("call"); closeMic(); Speaker.stop();
    if (running) running.abort(); else show("idle");
    standBy();
  }

  // ---- Two claps wake it. The microphone is only open for this while the switch is on.
  const ASLEEP = "Asleep. Clap twice to wake it.";
  let ears = null, started = false;
  function sleep(yes) {
    if (ears) { ears.stream.getTracks().forEach((t) => t.stop()); ears.ctx.close(); ears = null; }
    document.body.classList.toggle("asleep", yes);
  }
  async function standBy() {
    sleep(false);
    if (!$("clap").checked || inCall) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const ctx = new AudioContext(); await ctx.audioWorklet.addModule("/mic.js");
      if (!$("clap").checked || inCall) { stream.getTracks().forEach((t) => t.stop()); return ctx.close(); }
      const node = new AudioWorkletNode(ctx, "claps", { numberOfOutputs: 0 });
      ctx.createMediaStreamSource(stream).connect(node);
      node.port.onmessage = ({ data }) => {
        call("/api/note", JSON.stringify(data)).catch(() => {}); // loudness figures only, to tune this if claps are missed
        if (running || mic || inCall) return;
        if (data.what === "one") { Brain.sound(0.8); Brain.spark(); setTimeout(() => Brain.sound(0), 160); $("detail").textContent = "Heard one clap. Clap again."; clearTimeout(ears.t); ears.t = setTimeout(() => { if (ears && !running) $("detail").textContent = ASLEEP; }, 1800); }
        if (data.what === "two") startCall(true);
      };
      if (ctx.state === "suspended") await ctx.resume();
      ears = { stream, ctx }; document.body.classList.add("asleep");
      if (!running) show("idle", ASLEEP);
    } catch (e) { $("clap").checked = false; sleep(false); show("error", "The microphone is blocked. Allow it for this window, then try again."); }
  }
  async function boot() { // what it lists is really checked, not just for show
    const lines = $("boot"); lines.replaceChildren(); document.body.classList.add("booting"); Brain.spark();
    const add = (text) => lines.append(el("li", "", text));
    add("Microphone on");
    try {
      const s = await (await fetch("/api/status")).json(); add(`Model ${s.model}`);
      add(s.documents.length === 1 ? "1 document in memory" : `${s.documents.length} documents in memory`);
    } catch { add("The app isn't answering"); }
    setTimeout(() => document.body.classList.remove("booting"), 3200);
  }
  $("clap").onchange = () => {
    localStorage.setItem("clap", $("clap").checked ? "1" : ""); // remembered for next time
    standBy(); if (!$("clap").checked) return show("idle");
    prepare();
  };
  function prepare() {
    // gets speech ready now, so waking up is quick
    call("/api/listen", new Blob(), { "X-Start": "1" }).then(() => call("/api/speak", JSON.stringify({ text: "Ready." }))).catch(() => {});
  }
  $("call").onclick = () => startCall();
  $("hang").onclick = hangUp;
  $("cut").onclick = () => { if (running) running.abort(); else Speaker.stop(); };
  addEventListener("keydown", (ev) => { if (ev.key === "Escape") hangUp(); });

  return { ...Speaker, get playing() { return playing(); }, get inCall() { return inCall; }, closeMic, tell, dictate, startCall: () => startCall(), hangUp,
    ready() { if (started) return; started = true; if (localStorage.getItem("clap")) { $("clap").checked = true; standBy(); prepare(); } },
    async sample() { Speaker.begin(true); Speaker.text(`Hello, I'm ${document.title}. This is how I sound. `); await Speaker.finish(); show("idle"); } };
})();
