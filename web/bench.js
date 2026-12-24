"use strict";
// The workshop: a holographic workbench in a frame on the right. It loads the first time it is opened
// and stops drawing while it is hidden. The page inside is separate, see workshop/README.md.
const Bench = (() => {
  let frame = null, loading = null, quiet = false, said = null;
  const inside = () => frame && frame.contentWindow.CyrusWorkshop;
  const BUILD = /^(?:(?:hey|ok|okay|so|now|and|then|cyrus|please|can you|could you|let's|i (?:want|need) (?:you )?to)[\s,]+)*(?:add|make|build|create|design|put|place|drill|cut|punch|move|shift|raise|lift|lower|slide|rotate|turn|tilt|undo|redo|explode|pull|take it|collapse|assemble|run|spin|stop|start it|measure|weigh|how (?:heavy|big)|export|save|load|open|bring|show|clear|delete|remove|duplicate|copy|resize|change|set|select|connect|attach|fit|reset|scale|x-?ray|solid)\b/i;
  // In the normal chat only a plain request for an object counts, not a list, a poem or a plan.
  const MAKE = /^(?:(?:hey|ok|okay|so|cyrus|please|can you|could you|i want you to|i need you to)[\s,]+)*(?:make|build|draw|design|create|model|sketch|construct|3d print)\s+(?:(?:me|us)\s+)?(?:up\s+)?(?:an?|the|some|another|my|two|three|four|five|\d+)\s+(.+)/i;
  const WORDS = /\b(?:list|plan|poem|haiku|story|joke|summary|summaries|email|e-mail|mail|letter|message|text|reply|recipe|schedule|timetable|song|lyrics|rap|essay|paragraph|sentence|script|code|program|function|website|web ?page|app|quiz|question|test|excuse|decision|budget|name|names|title|slogan|speech|note|notes|reminder|report|document|spreadsheet|presentation|slides|calendar|menu|workout|routine|conclusion|comparison|guess|choice|difference|deal|wish|call|password|ascii|table of|chart|graph|strategy|argument|case|point|version|translation|outline|review|caption|post|tweet|bio|resume|cv)\b/i;
  const wanted = (text) => { const m = text.match(MAKE); return m && !WORDS.test(m[1]) ? m[1] : ""; };
  const building = (text) => BUILD.test(text) && !WORDS.test(text) || !!wanted(text) || /^(?:an?|one|two|three|four|\d+)\s/i.test(text);
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  function opener(text) { // what it says while it starts on something new
    const thing = wanted(text).split(/\s*(?:[,.!?]|\d|\b(?:with|that|which|and|for|by|four|please|on|in|to)\b)/i)[0].trim().split(/\s+/).slice(0, 3).join(" ");
    return thing ? pick([`On it. Building your ${thing} now.`, `Okay, one ${thing} coming up.`, `Sure. Watch the bench, I'm starting on the ${thing}.`]) : pick(["On it.", "Okay, let me work that out."]);
  }
  const OPEN = /\b(?:open|show|bring up|pull up|start)\b.{0,14}\bworkshop\b|\bwake up\b.*\bdaddy|\bdaddy'?s home\b/i, CLOSE = /\b(?:close|hide|shut)\b.{0,14}\bworkshop\b/i;
  function load() {
    return loading ||= new Promise((done, failed) => {
      frame = el("iframe"); frame.title = "Workshop"; frame.allow = "camera; microphone"; frame.src = "/workshop/index.html";
      frame.onload = () => {
        const w = inside(); if (!w) { loading = null; frame.remove(); return failed(new Error("The workshop didn't load.")); }
        frame.contentDocument.getElementById("b-clap").hidden = true; // the app already listens for claps
        w.setHost({
          ask: async (text, state) => { // each part goes on the bench as soon as the model has written it
            const talk = speaks() ? Voice.tell(opener(text), true) : null; show("thinking", "Working out how to build it");
            let last = null, n = 0;
            try {
              for await (const e of events(await call("/api/build", JSON.stringify({ text, parts: state.parts, selected: state.selected })))) {
                if (e.type !== "op") continue;
                if (last) w.run([last]); last = e.op; n++;
                if (n > 1 || last.name) show("writing", `Part ${n}${last.name ? `: ${last.name}` : ""}`); Brain.spark();
              }
            } catch (e) { if (!last) throw e; }
            finally { await talk; if (!running && !Voice.inCall) show("idle"); }
            return last ? [last] : []; // the workshop adds this one itself and says it is done
          },
          say: (text) => { if (quiet || !text) return; if (said) said.push(text); else if (speaks()) Voice.tell(text); },
        });
        camera(); controls(); done(w);
      };
      $("bench").append(frame);
    });
  }
  // The camera: only for hand control, only after a clear question, with a sign while it is on, and off when the workshop isn't showing.
  let cameraOff = () => {};
  function camera() {
    const d = frame.contentDocument, video = d.getElementById("cam"), hands = d.getElementById("b-hands");
    video.style.opacity = "0"; // the picture itself is never shown, only the outline of the hands
    const box = (css, ...parts) => { const b = d.createElement("div"); b.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);z-index:30;font-size:16px;border-radius:6px;" + css; b.append(...parts); b.hidden = true; d.body.append(b); return b; };
    const button = (text, act) => { const b = d.createElement("button"); b.type = "button"; b.textContent = text; b.style.cssText = "font-size:16px;padding:8px 14px"; b.onclick = act; return b; };
    const line = (text) => { const p = d.createElement("p"); p.textContent = text; p.style.margin = "0 0 12px"; return p; };
    let agreed = false;
    const question = box("top:22%;width:min(440px,90%);padding:20px;background:#04101c;border:1px solid #48dcff",
      line("Turn on your camera for hand control?"),
      line("This is optional. The camera is only used to follow your hands, so you can grab parts in the air. The picture stays on this laptop and is never saved, sent or shown. The mouse and your voice work without it."),
      button("Turn camera on", () => { question.hidden = true; agreed = true; hands.click(); agreed = false; }), " ", button("No thanks", () => { question.hidden = true; }));
    const sign = box("top:64px;padding:8px 8px 8px 16px;background:#5a0f0f;border:2px solid #ff6b5e;color:#fff;white-space:nowrap", "\u25CF Camera on, hand control only  ", button("Turn camera off", () => cameraOff()));
    question.setAttribute("role", "dialog"); sign.setAttribute("role", "status");
    cameraOff = async () => {
      question.hidden = true;
      if (video.srcObject) video.srcObject.getTracks().forEach((t) => t.stop()); // lets go of the camera at once
      for (let i = 0; i < 300 && hands.disabled; i++) await new Promise((r) => setTimeout(r, 100)); // it may still be starting
      if (hands.getAttribute("aria-pressed") === "true") { agreed = true; hands.click(); agreed = false; }
      if (!video.srcObject) sign.hidden = true;
    };
    hands.addEventListener("click", (ev) => {
      if (agreed) return;
      ev.preventDefault(); ev.stopImmediatePropagation();
      if (video.srcObject) cameraOff(); else question.hidden = !question.hidden;
    }, true);
    const look = () => { const on = !!video.srcObject; if (on !== !sign.hidden) sign.hidden = !on; if (on && ($("bench").hidden || document.hidden)) cameraOff(); };
    video.addEventListener("loadstart", look); video.addEventListener("emptied", look); setInterval(look, 500);
    document.addEventListener("visibilitychange", look);
  }
  const speaks = () => !!(choices && choices.speech && (Voice.inCall || choices.settings.aloud));
  // The workshop's own box gets the same microphone and call buttons as the chat.
  let callButton = null;
  function controls() {
    const d = frame.contentDocument, form = d.getElementById("cmd"), line = d.getElementById("line"), send = form.querySelector("button");
    line.placeholder = "Say or type what to build: make me a house";
    form.addEventListener("submit", (ev) => { ev.preventDefault(); ev.stopImmediatePropagation(); const t = line.value.trim(); if (!t || running || busy) return; line.value = ""; Voice.closeMic(); tell(t); }, true);
    if (!choices || !choices.speech) return;
    const button = (text, label) => { const b = d.createElement("button"); b.type = "button"; b.textContent = text; b.title = label; b.setAttribute("aria-label", label); send.before(b); return b; };
    const mic = button("", "Say what to build"); mic.style.lineHeight = "0"; mic.innerHTML = $("mic").innerHTML;
    mic.firstElementChild.style.cssText = "width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round";
    mic.onclick = () => { if (!busy) Voice.dictate(mic, (text) => { line.value = text; Voice.closeMic(); setTimeout(() => { line.value = ""; tell(text); }, 600); }, "Say what to build, then pause"); };
    callButton = button("Call", "Call and talk while it builds"); callButton.onclick = () => (Voice.inCall ? Voice.hangUp() : Voice.startCall());
    if (Voice.inCall) callButton.textContent = "Hang up";
  }
  let busy = false;
  async function tell(text) { // to the workshop if it is about building, otherwise an ordinary question
    if (!building(text)) return ask(text);
    busy = true;
    try { await inside().command(text); } catch (e) { show("error", e.message); } finally { busy = false; }
  }
  async function ready(w) { for (let i = 0; i < 80 && w.getState().asleep; i++) await new Promise((r) => setTimeout(r, 100)); return w; }
  async function open(yes = true) {
    $("bench").hidden = !yes; document.body.classList.toggle("bench", yes); $("benchButton").setAttribute("aria-pressed", String(yes)); $("benchButton").textContent = yes ? "Close workshop" : "Open workshop";
    if (!yes) { cameraOff(); if (inside()) inside().pause(); return; }
    try { const w = await load(); w.resume(); if (w.getState().asleep) w.wake(); return w; }
    catch (e) { open(false); show("error", e.message); }
  }
  $("benchButton").onclick = () => open($("bench").hidden);
  return {
    open,
    calling(yes) { if (callButton) callButton.textContent = yes ? "Hang up" : "Call"; },
    take(text) { // from the normal chat. True if it is something to build
      if (!($("bench").hidden ? wanted(text) : building(text))) return false;
      const turn = el("div", "turn"), instead = el("button", "", "Answer in the chat instead"); instead.type = "button";
      instead.onclick = () => { if (running || busy) return; turn.remove(); ask(text); };
      turn.append(el("p", "q", text), el("p", "note", "Building it in the workshop."), instead); $("log").append(turn); bottom();
      open().then((w) => w && ready(w)).then((w) => w && tell(text)); return true;
    },
    async wake() { if ($("bench").hidden || !inside()) return; quiet = true; try { await inside().wake(); } finally { quiet = false; } },
    async hear(text) { // true if what was said was meant for the workshop
      if (CLOSE.test(text)) { open(false); await Voice.tell("Workshop closed."); return true; }
      if (OPEN.test(text)) { const was = !$("bench").hidden && inside() && !inside().getState().asleep; await open(); if (was) await Voice.tell("It's already open."); return true; }
      if (!($("bench").hidden ? wanted(text) : building(text))) return false;
      const w = await open(); if (!w) return false;
      quiet = true; await ready(w); quiet = false; // no greeting, it is already in a conversation
      said = [];
      try { const r = await inside().command(text); if (!said.length) said.push(r && r.ok ? "Done." : "I didn't get that one. Try it another way."); }
      finally { const words = said.join(" "); said = null; await Voice.tell(words); }
      return true;
    },
  };
})();
