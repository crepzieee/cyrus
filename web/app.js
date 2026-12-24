"use strict";
const $ = (id) => document.getElementById(id);
const LABEL = { idle: "Ready", searching: "Searching your documents", thinking: "Thinking", writing: "Writing",
                checking: "Checking the facts", learning: "Reading",
                listening: "Listening", speaking: "Speaking", error: "Something went wrong" };
const TOOL = { calculate: "Calculating", search_documents: "Searching again for", search_wikipedia: "Looking on Wikipedia for" };
let history = [], running = null;

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
function show(state, detail = "") {
  if (Voice.playing && ["writing", "checking"].includes(state)) state = "speaking";
  $("state").textContent = LABEL[state] || state; $("state").dataset.now = state; $("detail").textContent = detail; Brain.set(state); }
function setRunning(ctl) { running = ctl; $("send").textContent = ctl ? "Stop" : "Ask"; $("pick").disabled = !!ctl; document.querySelectorAll("#list button, #behave select, #behave input:not(#aloud), #mic, #call").forEach((b) => (b.disabled = !!ctl)); }
function bottom() { $("log").scrollTop = $("log").scrollHeight; }

async function call(path, body, headers = {}, signal) {
  let r;
  try { r = await fetch(path, { method: "POST", body, signal, headers: { "X-Local-AI": "1", ...headers } }); }
  catch (e) { if (e.name === "AbortError") throw e; throw new Error("The app isn't running. Close this window and open it again from its icon."); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "The request failed.");
  return r;
}
async function* events(r) {
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const lines = buffer.split("\n"); buffer = lines.pop();
    for (const line of lines) { const e = JSON.parse(line); if (e.type === "error") throw new Error(e.error); yield e; }
  }
}

async function refresh() {
  const { documents } = await (await fetch("/api/status")).json();
  $("list").replaceChildren(...documents.map((d) => {
    const li = el("li"); li.dataset.name = d.name; li.append(el("span", "", d.name));
    const b = el("button", "", "✕"); b.title = `Forget ${d.name}`; b.setAttribute("aria-label", b.title);
    b.onclick = async () => {
      if (!confirm(`Forget ${d.name}? Your original file isn't touched.`)) return;
      try { await call("/api/remove", JSON.stringify({ id: d.id })); await refresh(); } catch (e) { show("error", e.message); }
    };
    li.append(b); return li;
  }));
  return documents;
}

async function addFiles(files) {
  if (running || !files.length) return;
  setRunning(new AbortController());
  const problems = []; let added = 0;
  for (const f of files) {
    show("learning", f.name);
    try {
      for await (const e of events(await call("/api/upload", f, { "X-Filename": encodeURIComponent(f.name) }, running.signal))) if (e.type === "added") added++;
    } catch (e) { if (e.name === "AbortError") break; problems.push(e.message); }
  }
  setRunning(null);
  try { await refresh(); } catch { /* the message below already covers it */ }
  problems.length ? show("error", problems.join(" ")) : show("idle", added === 1 ? "1 document read" : `${added} documents read`);
}

function openSource(turn, s, quote) {
  const old = turn.querySelector(".source"), same = old && old.dataset.key === s.n + quote;
  if (old) old.remove();
  if (same) return;
  const box = el("div", "source"); box.dataset.key = s.n + quote;
  box.append(el("b", "", s.title + (s.page ? `, page ${s.page}` : "")));
  const at = s.text.indexOf(quote);
  if (at < 0) box.append(s.text);
  else box.append(s.text.slice(0, at), el("mark", "", quote), s.text.slice(at + quote.length));
  if (s.url && s.url.startsWith("https://")) { const a = el("a", "", "\nOpen the page"); a.href = s.url; a.target = "_blank"; a.rel = "noopener noreferrer"; box.append(a); }
  turn.append(box); box.scrollIntoView({ block: "nearest" });
}

function render(turn, box, e) {
  box.className = "a"; box.replaceChildren();
  e.sentences.forEach((s, i) => {
    if (i) box.append(s.new_line ? "\n" : " ");
    const span = el("span", ["unsupported", "inferred"].includes(s.status) ? s.status : "", s.text.replace(/\*\*/g, ""));
    if (s.status === "unsupported") span.title = "The sources don't back this up";
    box.append(span);
    for (const c of s.sources) {
      const source = e.sources.find((x) => x.n === c.n), b = el("button", "cite", String(c.n));
      b.type = "button"; b.setAttribute("aria-label", `Show source ${c.n}: ${source.title}`);
      b.onclick = () => openSource(turn, source, c.quote); box.append(b);
    }
  });
  const guess = e.sentences.some((s) => s.status === "inferred");
  for (const c of e.calculations) turn.append(el("p", "note", `Calculated: ${c}`));
  const bad = e.sentences.filter((s) => s.status === "unsupported").length;
  if (e.small_talk) return;
  if (!e.checked) turn.append(el("p", "note warn", "From the model's own memory, not checked against any source."));
  else if (bad) turn.append(el("p", "note bad", "The underlined part couldn't be matched to a source. Check it yourself before relying on it."));
  else if (guess) turn.append(el("p", "note warn", "The dotted part is the AI's own conclusion, using a number from your question. No source states it directly."));
  else if (e.sources.length) turn.append(el("p", "note", "Every claim matches its source. Click a number to see where it came from."));
}

async function ask(question, spoken = false) {
  const ctl = new AbortController(); setRunning(ctl); Brain.release();
  const turn = el("div", "turn"), box = el("div", "a draft"), aloud = !!(spoken || (choices && choices.speech && choices.settings.aloud));
  // When the answer is read aloud, each word appears as it is said.
  Voice.begin(aloud, (said) => { box.textContent = said; if (spoken) $("caption").textContent = said; bottom(); }); ctl.signal.onabort = () => Voice.stop();
  turn.append(el("p", "q", question), box); $("log").append(turn); bottom();
  let detail = "", finished = false;
  try {
    const body = JSON.stringify({ question, history, spoken, web: $("web").checked });
    for await (const e of events(await call("/api/ask", body, {}, ctl.signal))) {
      if (e.type === "state") show(e.state, detail);
      else if (e.type === "found") {
        Brain.recall(e.passages);
        detail = e.titles.length ? `Found something in ${e.titles.join(", ")}` : detail; $("detail").textContent = detail;
        document.querySelectorAll("#list li").forEach((li) => li.classList.toggle("lit", e.titles.includes(li.dataset.name) || li.classList.contains("lit")));
      } else if (e.type === "tool") { detail = `${TOOL[e.name] || e.name} ${e.input}`; show("searching", detail); }
      else if (e.type === "text") { if (!aloud) box.textContent += e.text; Voice.text(e.text); Brain.spark(); bottom(); }
      else if (e.type === "clear") { box.textContent = ""; Voice.clear(); }
      else if (e.type === "done") { finished = true; await Voice.finish(); if (ctl.signal.aborted) throw new DOMException("", "AbortError"); render(turn, box, e); history.push({ question, answer: e.sentences.map((s) => s.text).join(" ") }); history = history.slice(-2); }
    }
    if (!finished) throw new Error("The answer stopped partway. Try again.");
    show("idle");
  } catch (e) {
    Voice.stop();
    if (e.name === "AbortError") { turn.append(el("p", "note", "Stopped.")); show("idle"); }
    else { box.remove(); turn.append(el("p", "note bad", e.message)); show("error", e.message); }
  }
  setRunning(null); Brain.release(); bottom();
  document.querySelectorAll("#list li.lit").forEach((li) => li.classList.remove("lit"));
}

// How it behaves. Each change is saved at once and applies from the next question.
let choices = null;
function fill(select, options, value) {
  select.replaceChildren(...options.map((o) => { const e = el("option", "", o.name); e.value = o.id; return e; }));
  select.value = value;
}
function showSettings(s, note = "") {
  choices.settings = s;
  const models = choices.models.map((m) => ({ id: m.name, name: `${m.name} (${m.gb} GB${m.tight ? ", may not fit in memory" : ""})` }));
  if (!models.some((m) => m.id === s.model)) models.unshift({ id: s.model, name: s.model });
  fill($("personality"), choices.personalities, s.personality);
  fill($("length"), choices.lengths, s.length);
  fill($("model"), models, s.model);
  $("custom").value = s.custom; $("custom").maxLength = choices.max_custom;
  fill($("voice"), choices.voices, s.voice); $("aloud").checked = s.aloud; if (choices.speech) Voice.ready();
  for (const id of ["mic", "call", "sound", "clapBox"]) $(id).hidden = !choices.speech;
  $("customBox").hidden = s.personality !== "custom";
  const name = (list, id) => list.find((o) => o.id === id).name;
  $("now").textContent = `${name(choices.personalities, s.personality)}, ${name(choices.lengths, s.length).toLowerCase()} answers, ${s.model}`;
  const chosen = choices.models.find((m) => m.name === s.model);
  $("behaveNote").textContent = note || choices.problem
    || (chosen && chosen.tight ? "This model may not fit in this computer's memory. If everything slows down, pick a smaller one." : "")
    || (s.length === "detailed" ? "Detailed answers take longer to write." : "")
    || (choices.models.length === 1 ? "This is the only chat model installed. Others you add in Ollama appear here." : "");
}
async function saveSettings(change) {
  try { showSettings((await (await call("/api/settings", JSON.stringify(change))).json()).settings); }
  catch (e) { showSettings(choices.settings, e.message); }
}
async function loadSettings() { choices = await (await fetch("/api/settings")).json(); showSettings(choices.settings); }
for (const id of ["personality", "length", "model", "custom"]) $(id).onchange = async () => {
  await saveSettings({ [id]: $(id).value });
  if (id === "personality" && $(id).value === "custom") $("custom").focus();
};
$("aloud").onchange = () => { if (!$("aloud").checked) Voice.stop(); saveSettings({ aloud: $("aloud").checked }); };
$("voice").onchange = async () => { await saveSettings({ voice: $("voice").value }); if (!running) Voice.sample(); };
$("behave").ontoggle = () => { if ($("behave").open && !running) loadSettings().catch(() => {}); }; // finds newly added models
loadSettings().catch(() => {});

$("form").onsubmit = (ev) => {
  ev.preventDefault();
  if (running) return running.abort();
  const q = $("question").value.trim(); if (!q) return;
  $("question").value = ""; Voice.closeMic(); if (!Bench.take(q)) ask(q);
};
$("question").onkeydown = (ev) => { if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); if (!running) $("form").requestSubmit(); } };
$("pick").onclick = () => $("file").click();
$("file").onchange = async () => { const files = [...$("file").files]; $("file").value = ""; await addFiles(files); };
addEventListener("dragover", (ev) => { ev.preventDefault(); document.body.classList.add("drop"); });
addEventListener("dragleave", (ev) => { if (!ev.relatedTarget) document.body.classList.remove("drop"); });
addEventListener("drop", (ev) => { ev.preventDefault(); document.body.classList.remove("drop"); addFiles([...ev.dataTransfer.files]); });
refresh().then((d) => show("idle", d.length ? "" : "Add a document to give it something to know"), () => show("error", "The app isn't running. Close this window and open it again from its icon."));

// Shown after an update until it is dismissed, so it is clear that the new version is running.
const VERSION = "4", NEWS = ["Talk in the workshop: press the microphone there and say what to build, or press Call.",
  "The camera is only for hand control, which is optional. It now asks first, shows a clear sign while it is on, and turns off when the workshop closes.",
  "Ask for an object anywhere, like \"make me a tree\", and Cyrus builds it in the workshop, piece by piece.",
  "The workshop is here. Press Open workshop above the brain, or say \"open the workshop\" on a call.",
  "Two claps should be picked up much better now. Tick Clap twice to wake, and it stays ticked next time.",
  "Cyrus has a deeper, smoother voice, and the words appear as they are said.", "The brain is always moving.", "The \"can't reach this page\" error is fixed."];
$("behaveNote").after(el("p", "note", `Version ${VERSION}`));
if (localStorage.getItem("seen") !== VERSION) {
  const box = el("div", "news"), list = el("ul"), ok = el("button", "", "Got it"); ok.type = "button";
  list.append(...NEWS.map((n) => el("li", "", n))); ok.onclick = () => { localStorage.setItem("seen", VERSION); box.remove(); };
  box.append(el("b", "", "What's new"), list, ok); $("log").append(box);
}
