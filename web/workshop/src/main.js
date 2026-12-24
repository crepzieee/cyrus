import * as THREE from 'three';
import { Stage } from './scene.js';
import { TYPES, DIM_LABELS, cleanDims, partHeight, volume } from './parts.js';
import { PRESETS, PRESET_NAMES } from './presets.js';
import { parse } from './commands.js';
import { toSTL } from './export.js';
import { Hands } from './hands.js';
import { sound, play, unlockAudio, speak, listenForClaps, stopListening, isListening } from './audio.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const MATERIALS = { PLA: 1.24, PETG: 1.27, Aluminium: 2.7, Steel: 7.85 };
const STORE = 'cyrus-workshop:';
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(STORE + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(STORE + k, JSON.stringify(v)); return true; } catch { return false; } },
};

let stage;
try { stage = new Stage($('view')); } catch (e) {
  // Without this the ring would sit there and ignore every click.
  $('wake').disabled = $('b-clap').disabled = true;
  $('sleepnote').textContent = "The workshop can't draw 3D here. Turn on graphics acceleration in the browser's settings, then open it again.";
  throw e;
}
let design = { name: 'Untitled', material: 'PLA', parts: [] };
let selected = null, nextId = 1, undo = [], redo = [], measuring = null, asleep = true, paused = false, host = {};

// ---------- design state ----------
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Math.min(5000, Math.max(-5000, Number(v))) : d);
const vec = (v, d = [0, 0, 0]) => (Array.isArray(v) && v.length === 3 ? v.map((x, i) => num(x, d[i])) : [...d]);
// Everything from a file, storage or the AI model passes through here, so bad values can't get in.
function cleanPart(p) {
  if (!p || !Object.hasOwn(TYPES, p.type)) return null;
  const dims = cleanDims(p.type, p.dims || {});
  const out = { id: nextId++, type: p.type, name: String(p.name || TYPES[p.type].label).slice(0, 40), dims, pos: [0, 0, 0], rot: vec(p.rot), mode: p.mode === 'cut' ? 'cut' : 'solid', spin: num(p.spin) };
  out.pos = vec(p.pos, [0, partHeight(out) / 2, 0]);
  if (Array.isArray(p.explode)) out.explode = vec(p.explode);
  return out;
}
const cleanDesign = (d) => ({ name: String(d?.name || 'Untitled').slice(0, 40), material: Object.hasOwn(MATERIALS, d?.material) ? d.material : 'PLA', parts: (Array.isArray(d?.parts) ? d.parts : []).slice(0, 300).map(cleanPart).filter(Boolean) });
const part = (id = selected) => design.parts.find((p) => p.id === id);
const snap = () => JSON.stringify(design);

function change(fn, opts) {
  undo.push(snap()); if (undo.length > 80) undo.shift(); redo = [];
  fn(); refresh(opts);
}
function refresh(opts) {
  if (!part()) selected = null;
  stage.sync(design.parts, opts); stage.select(selected);
  store.set('current', design);
  $('b-undo').disabled = !undo.length; $('b-redo').disabled = !redo.length;
  $('name').value = design.name;
  clearTape(); drawInfo(); emit('change', getState());
}
function step(from, to) {
  if (!from.length) return false;
  to.push(snap()); design = JSON.parse(from.pop()); refresh(); return true;
}
function select(id, quiet) { if (id && id !== selected && !quiet) play('pick'); selected = id ?? null; stage.select(selected); drawInfo(); }

function stats() {
  let mm3 = 0; const m = new Map();
  for (const p of design.parts) if (p.mode !== 'cut') { const v = volume(stage.nodes.get(p.id).mesh.geometry); mm3 += v; m.set(p.id, v); }
  const b = stage.bounds(null, true), s = b.isEmpty() ? new THREE.Vector3() : b.getSize(new THREE.Vector3());
  return { size: [s.x, s.y, s.z].map((v) => Math.round(v * 10) / 10), grams: (mm3 / 1000) * MATERIALS[design.material], cm3: mm3 / 1000, each: m };
}
const fmt = (v) => String(Math.round(v * 10) / 10);
const grams = (g) => (g >= 1000 ? `${(g / 1000).toFixed(2)} kg` : `${g < 10 ? g.toFixed(1) : Math.round(g)} g`);

// ---------- talking to Cyrus ----------
const embedded = window.parent !== window;
function emit(event, data) {
  try { host.onEvent?.(event, data); } catch (e) { console.error(e); }
  if (embedded && location.origin !== 'null') window.parent.postMessage({ source: 'cyrus-workshop', event, data }, location.origin);
}
function say(text, aloud = true) {
  $('say').textContent = text;
  if (aloud) { if (host.say) host.say(text); else if (!embedded) speak(text); emit('say', text); }
}

// ---------- operations: the one door for buttons, typed commands and the AI ----------
function place(p, given) {
  if (given) return;
  const b = stage.bounds(null, true);
  if (b.isEmpty()) return;
  const half = p.type === 'gear' ? (p.dims.module * (p.dims.teeth + 2)) / 2 : (p.dims.w ?? p.dims.across ?? p.dims.dia) / 2;
  p.pos[0] = Math.round(b.max.x + half + 10);
}
const OPS = {
  add(o) {
    const p = cleanPart(o); if (!p) return `I don't have a part called "${o.type}".`;
    if (design.parts.length >= 300) return 'That is 300 parts, which is as many as the bench holds.';
    if (p.mode !== 'cut') place(p, o.pos);
    change(() => { design.parts.push(p); selected = p.id; }, { reveal: true }); play('add'); stage.fit();
    return `${p.name} added.`;
  },
  drill(o) {
    const t = part(); if (!t || t.mode === 'cut') return 'Pick the part you want the hole in first.';
    const h = Math.round(stage.bounds(t.id, true).getSize(new THREE.Vector3()).y + 4);
    const p = cleanPart({ type: 'cylinder', name: `${fmt(num(o.dia, 6))} mm hole`, mode: 'cut', dims: { dia: num(o.dia, 6), h }, pos: t.pos });
    change(() => { design.parts.push(p); selected = p.id; }); play('add');
    return `Drilled a ${fmt(p.dims.dia)} mm hole through ${t.name}. Drag it to move it.`;
  },
  mode(o) { return edit((p) => { p.mode = o.mode === 'cut' ? 'cut' : 'solid'; return p.mode === 'cut' ? `${p.name} now cuts through whatever it touches.` : `${p.name} is solid again.`; }); },
  resize(o) { return edit((p) => { p.dims = cleanDims(p.type, { ...p.dims, ...wide(p, o.dims) }); return `${p.name} resized.`; }); },
  grow(o) {
    return edit((p) => {
      const key = o.key === 'wide' ? Object.keys(wide(p, { wide: 1 }))[0] : o.key;
      const k = key in p.dims ? key : 'thick' in p.dims ? 'thick' : Object.keys(p.dims)[0];
      const v = o.by !== undefined ? p.dims[k] + num(o.by) : p.dims[k] * num(o.factor, 1.25);
      p.dims = cleanDims(p.type, { ...p.dims, [k]: v }); return `${DIM_LABELS[k]} is now ${fmt(p.dims[k])}${k === 'teeth' ? '' : ' mm'}.`;
    });
  },
  scale(o) {
    return edit((p) => { const d = { ...p.dims }; for (const k in d) if (k !== 'teeth') d[k] *= num(o.by, 1); p.dims = cleanDims(p.type, d); return `${p.name} scaled by ${fmt(num(o.by, 1))}.`; });
  },
  move(o) { return edit((p) => { p.pos = o.to ? vec(o.to, p.pos) : p.pos.map((v, i) => v + vec(o.by)[i]); return `${p.name} moved.`; }); },
  rotate(o) { return edit((p) => { const i = 'xyz'.indexOf(o.axis || 'y'); p.rot[i < 0 ? 1 : i] = (p.rot[i < 0 ? 1 : i] + num(o.deg)) % 360; return `${p.name} turned ${fmt(Math.abs(num(o.deg)))} degrees.`; }); },
  spin(o) { return edit((p) => { p.spin = num(o.rpm); return p.spin ? `${p.name} will turn at ${fmt(p.spin)} rpm when you press Run.` : `${p.name} stays still.`; }); },
  rename(o) { return edit((p) => { p.name = String(o.name || p.name).slice(0, 40); return `Renamed to ${p.name}.`; }); },
  delete() { const p = part(); if (!p) return 'Nothing is selected.'; change(() => { design.parts = design.parts.filter((q) => q !== p); selected = null; }); play('remove'); return `${p.name} removed.`; },
  duplicate() {
    const p = part(); if (!p) return 'Nothing is selected.';
    const q = cleanPart(JSON.parse(JSON.stringify(p))); q.pos[0] += Math.round(stage.bounds(p.id, true).getSize(new THREE.Vector3()).x + 6);
    change(() => { design.parts.push(q); selected = q.id; }, { reveal: true }); play('add'); return `${p.name} copied.`;
  },
  select(o) { const p = design.parts.findLast((q) => q.id === o.id || q.type === o.type || q.name.toLowerCase() === String(o.name || '').toLowerCase()); if (!p) return "I can't find that part."; select(p.id); return `${p.name} selected.`; },
  clear() { if (!design.parts.length) return 'The bench is already empty.'; change(() => { design = { name: 'Untitled', material: design.material, parts: [] }; }); setExplode(0); stage.fit(); return 'Bench cleared. Undo brings it back.'; },
  preset(o) {
    if (!Object.hasOwn(PRESETS, o.name)) return "I don't have that starter design.";
    change(() => { design = cleanDesign(PRESETS[o.name]()); selected = null; }, { reveal: true }); setExplode(0); setMotion(false); stage.fit(); play('open');
    return `${design.name} on the bench, ${design.parts.length} parts.`;
  },
  load(o) { const d = cleanDesign(o.design); if (!d.parts.length) return 'That design has no parts I can read.'; change(() => { design = d; selected = null; }, { reveal: true }); setExplode(0); stage.fit(); play('open'); return `${d.name} opened.`; },
  open(o) {
    const all = store.get('designs', {}), k = Object.keys(all).find((n) => n.toLowerCase() === String(o.name).toLowerCase());
    return k ? OPS.load({ design: all[k] }) : `I don't have a saved design called "${o.name}".`;
  },
  save(o) {
    if (!design.parts.length) return 'There is nothing on the bench to save.';
    if (o.name) design.name = String(o.name).slice(0, 40);
    if (design.name === 'Untitled') { $('name').focus(); $('name').select(); return 'Give it a name at the top left, then save again.'; }
    const all = store.get('designs', {}); all[design.name] = design; $('name').value = design.name; store.set('current', design);
    return store.set('designs', all) ? `Saved as ${design.name}.` : "This window can't store designs. Use Export to keep a copy.";
  },
  explode(o) {
    if (!design.parts.length) return 'There is nothing on the bench to pull apart.';
    const a = Math.min(1, Math.max(0, num(o.amount, 1))); play(a > stage.explodeTo ? 'open' : 'close'); setExplode(a); stage.fit(); return a ? 'Pulled apart.' : 'Back together.';
  },
  motion(o) {
    // "Spin it" gives a still part a speed first; plain "run" doesn't.
    if (o.on && o.rpm && part()) { const p = part(); if (!p.spin) change(() => { p.spin = num(o.rpm, 20); }); }
    const can = design.parts.some((p) => p.spin); if (o.on && !can) return 'Nothing is set to turn yet. Pick a part and give it a spin speed.';
    setMotion(!!o.on); return o.on ? 'Running.' : 'Stopped.';
  },
  view(o) { stage.solid = o.mode === 'solid'; stage.paint(); $('b-solid').setAttribute('aria-pressed', stage.solid); return stage.solid ? 'Solid view.' : 'Hologram view.'; },
  measure() { setMeasure(!measuring); return measuring ? 'Click two points and I will give you the distance.' : 'Measuring off.'; },
  fit() { stage.fit(); return 'View centred.'; },
  report() {
    if (!design.parts.length) return 'The bench is empty.';
    const s = stats(); return `${design.name} is ${s.size.map(fmt).join(' × ')} mm and about ${grams(s.grams)} in solid ${design.material}.`;
  },
  export() { if (!design.parts.some((p) => p.mode !== 'cut')) return 'There is nothing solid to export.'; openExport(); return 'Ready when you are. Shall I export it?'; },
  undo: () => (step(undo, redo) ? 'Undone.' : 'Nothing to undo.'),
  redo: () => (step(redo, undo) ? 'Redone.' : 'Nothing to redo.'),
  sleep() { sleep(); return ''; },
};
function wide(p, d = {}) {
  const { wide: w, ...rest } = d; if (w === undefined) return rest;
  if (p.type === 'gear') return { ...rest, module: w / (p.dims.teeth + 2) };
  return { ...rest, ['w' in p.dims ? 'w' : 'across' in p.dims ? 'across' : 'dia']: w };
}
function edit(fn) { const p = part(); if (!p) return 'Pick a part first.'; let msg; change(() => { msg = fn(p); }); return msg; }

function run(ops) {
  const out = (Array.isArray(ops) ? ops : [ops]).slice(0, 100).map((o) => {
    if (!o || !Object.hasOwn(OPS, o.op)) return { ok: false, message: `Unknown operation: ${String(o?.op)}` };
    try { return { ok: true, message: OPS[o.op](o) }; } catch (e) { console.error(e); return { ok: false, message: "That didn't work." }; }
  });
  return { results: out, state: getState() };
}
const getState = () => ({ name: design.name, material: design.material, selected, asleep, explode: stage.explodeTo, running: stage.motion, parts: design.parts.map((p) => ({ ...p })) });

async function command(text) {
  text = String(text).trim().slice(0, 300); if (!text) return null;
  if (asleep) { if (/\bwake\b|daddy/i.test(text)) { wake(); return { ok: true }; } return { ok: false, message: 'The workshop is asleep.' }; }
  const got = parse(text);
  if (got) { const r = run(got.ops), many = r.results.length > 1; say(many && got.ops.every((o) => o.op === 'add') ? `${r.results.length} parts added.` : r.results.at(-1).message); return { ok: r.results.every((x) => x.ok), ...r }; }
  if (host.ask) {
    say('Thinking about that one.', false);
    try { const ops = await host.ask(text, getState()); if (ops?.length) { const r = run(ops); say(r.results.filter((x) => x.ok).length === r.results.length ? 'Done. Have a look.' : 'I managed part of that.'); return r; } } catch (e) { console.error(e); }
  }
  play('no'); say('I didn\'t get that. Try "add a 40 mm gear with 16 teeth", "drill a 10 mm hole" or "pull it apart".', false);
  return { ok: false, message: 'Not understood' };
}

// ---------- panels ----------
const ICONS = {
  box: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8', cylinder: 'M5 6c0-3 14-3 14 0v12c0 3-14 3-14 0zM5 6c0 3 14 3 14 0', tube: 'M4 6c0-3 16-3 16 0v12c0 3-16 3-16 0zM4 6c0 3 16 3 16 0M8 6c0-1.300 8-1.300 8 0s-8 1.300-8 0',
  sphere: 'M12 3a9 9 0 100 18 9 9 0 000-18M3 12c0 4 18 4 18 0', cone: 'M12 3L4 18c0 3 16 3 16 0zM4 18c0-2.500 16-2.500 16 0', ring: 'M12 6c-12 0-12 12 0 12s12-12 0-12M12 9.500c-6 0-6 4 0 4s6-4 0-4',
  gear: 'M10.500 3h3l.5 3 2 1 2.600-1.600 2 2L19 10l.8 2 0 0 2 .5v0l-2 1.500-.8 2 1.600 2.600-2 2L16 19l-2 1-.5 2h-3L10 20l-2-1-2.600 1.600-2-2L5 16l-1-2-2-.5v-3L4 10l1-2-1.600-2.600 2-2L8 5l2-1zM12 9a3 3 0 100 6 3 3 0 000-6',
  plate: 'M2 13l10-6 10 6-10 6zM2 13v2l10 6 10-6v-2M7 13h.1M17 13h.1M12 10h.1M12 16h.1', hex: 'M7 4h10l5 8-5 8H7l-5-8z',
};
for (const [type, t] of Object.entries(TYPES)) {
  const b = el('button', { title: `Add ${t.label.toLowerCase()}` });
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[type]}"/></svg>`; b.append(el('span', { textContent: t.label })); b.setAttribute('aria-label', `Add ${t.label.toLowerCase()}`);
  b.onclick = () => say(OPS.add({ type }), false); $('rail').append(b);
}

function field(label, value, onset, props = {}) {
  const i = el('input', { type: 'number', value: fmt(value), step: 1, ...props }); i.setAttribute('aria-label', label);
  i.onchange = () => { if (i.value !== '' && Number.isFinite(i.valueAsNumber)) onset(i.valueAsNumber); else i.value = fmt(value); };
  return i;
}
function drawInfo() {
  const box = $('info'), p = part(); box.replaceChildren();
  const row = (l, node) => box.append(el('div', { className: 'f' }, el('span', { textContent: l }), node));
  const btns = (...b) => box.append(el('div', { className: 'row' }, ...b.map(([t, fn, cls = '']) => el('button', { textContent: t, onclick: fn, className: cls }))));
  if (!p) {
    box.append(el('h2', { textContent: 'On the bench' }));
    if (!design.parts.length) { box.append(el('p', { className: 'hint', textContent: 'Empty. Add a part from the left, or open a starter design.' })); btns(...Object.entries(PRESET_NAMES).map(([k, n]) => [n, () => say(OPS.preset({ name: k }))])); return; }
    const s = stats();
    row('Parts', el('b', { textContent: design.parts.length })); row('Width', el('b', { textContent: `${fmt(s.size[0])} mm` })); row('Depth', el('b', { textContent: `${fmt(s.size[2])} mm` })); row('Height', el('b', { textContent: `${fmt(s.size[1])} mm` }));
    row('Weight, solid', el('b', { textContent: grams(s.grams) }));
    const m = el('select', {}, ...Object.keys(MATERIALS).map((k) => el('option', { textContent: k, selected: k === design.material }))); m.setAttribute('aria-label', 'Material');
    m.onchange = () => change(() => { design.material = m.value; }); row('Material', m);
    box.append(el('p', { className: 'hint', textContent: 'Click a part to edit it. Drag it to slide it, or hold Shift to lift it.' })); return;
  }
  const nm = el('input', { value: p.name, maxLength: 40 }); nm.setAttribute('aria-label', 'Part name'); nm.onchange = () => run({ op: 'rename', name: nm.value }); box.append(el('h2', {}, nm));
  for (const [k, v] of Object.entries(p.dims)) row(DIM_LABELS[k] + (k === 'teeth' ? '' : ', mm'), field(DIM_LABELS[k], v, (n) => run({ op: 'resize', dims: { [k]: n } }), { step: k === 'module' ? 0.5 : 1 }));
  if (p.type === 'gear') row('Pitch circle', el('b', { textContent: `${fmt(p.dims.module * p.dims.teeth)} mm` }));
  if (p.mode !== 'cut') row(`Weight, ${design.material}`, el('b', { textContent: grams((stats().each.get(p.id) / 1000) * MATERIALS[design.material]) }));
  box.append(el('hr', { className: 'sep' }));
  const three = (l, arr, set) => box.append(el('div', { className: 'f three' }, el('span', { textContent: l }), ...[0, 2, 1].map((i) => field(`${l} ${'xyz'[i]}`, arr[i], (n) => set(i, n)))));
  three('Place', p.pos, (i, n) => run({ op: 'move', to: p.pos.map((v, k) => (k === i ? n : v)) }));
  three('Turn', p.rot, (i, n) => run({ op: 'rotate', axis: 'xyz'[i], deg: n - p.rot[i] }));
  row('Spin, rpm', field('Spin', p.spin, (n) => run({ op: 'spin', rpm: n })));
  box.append(el('hr', { className: 'sep' }));
  btns([p.mode === 'cut' ? 'Make solid' : 'Use as a cutter', () => say(OPS.mode({ mode: p.mode === 'cut' ? 'solid' : 'cut' }), false)], ['Sit on bench', () => edit((q) => { q.pos[1] = Math.round((q.pos[1] - stage.bounds(q.id, true).min.y) * 10) / 10; })]);
  box.append(el('div', { style: 'height:5px' }));
  btns(['Copy', () => say(OPS.duplicate(), false)], [stage.gizmo.mode === 'rotate' ? 'Move arrows' : 'Turn handles', () => { stage.gizmo.setMode(stage.gizmo.mode === 'rotate' ? 'translate' : 'rotate'); drawInfo(); }], ['Delete', () => say(OPS.delete(), false), 'risk']);
}

function toggle(id, on) { for (const k of ['menu', 'ask']) $(k).hidden = !(k === id && on); }
function openMenu() {
  const m = $('menu'), all = store.get('designs', {}); m.replaceChildren(el('h2', { textContent: 'Starter designs' }));
  m.append(el('div', { className: 'grid' }, ...Object.entries(PRESET_NAMES).map(([k, n]) => el('button', { textContent: n, onclick: () => { toggle(); say(OPS.preset({ name: k })); } }))));
  m.append(el('h2', { textContent: 'Your designs' }));
  const names = Object.keys(all); if (!names.length) m.append(el('p', { className: 'hint', textContent: 'None saved yet.' }));
  for (const n of names) m.append(el('div', { className: 'it' }, el('button', { textContent: n, onclick: () => { toggle(); say(OPS.open({ name: n })); } }),
    el('button', { textContent: 'Delete', className: 'risk', onclick: (e) => { const b = e.currentTarget; if (b.dataset.sure) { delete all[n]; store.set('designs', all); openMenu(); } else { b.dataset.sure = 1; b.textContent = 'Really delete?'; } } })));
  const f = el('input', { type: 'file', accept: '.json', hidden: true });
  f.onchange = async () => { const file = f.files[0]; if (!file) return; toggle(); try { say(OPS.load({ design: JSON.parse(await file.text()) })); } catch { say("I can't read that file.", false); } };
  m.append(el('hr', { className: 'sep' }), el('div', { className: 'row' },
    el('button', { textContent: 'Save this one', onclick: () => { say(OPS.save({})); if (design.name !== 'Untitled') openMenu(); else toggle(); } }), el('button', { textContent: 'Open a file', onclick: () => f.click() }), el('button', { textContent: 'New', onclick: () => { toggle(); say(OPS.clear(), false); } }), f));
  toggle('menu', true);
}
function download(data, name, type) { const u = URL.createObjectURL(new Blob([data], { type })); el('a', { href: u, download: name }).click(); setTimeout(() => URL.revokeObjectURL(u), 5000); }
const fileName = () => design.name.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'design';
function exportSTL() {
  const list = design.parts.filter((p) => p.mode !== 'cut').map((p) => ({ geometry: stage.nodes.get(p.id).mesh.geometry, matrix: new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...p.rot.map(THREE.MathUtils.degToRad))).setPosition(...p.pos) }));
  return toSTL(list);
}
function openExport() {
  const s = stats(), a = $('ask'); a.replaceChildren(el('h2', { textContent: `Export ${design.name}?` }));
  const row = (l, v) => a.append(el('div', { className: 'f', style: 'grid-template-columns:1fr auto' }, el('span', { textContent: l }), el('b', { textContent: v })));
  row('Size', `${fmt(s.size[0])} × ${fmt(s.size[2])} × ${fmt(s.size[1])} mm`); row('Weight if printed solid', `${grams(s.grams)} ${design.material}`);
  row('Common 220 mm print bed', Math.max(s.size[0], s.size[2]) <= 220 && s.size[1] <= 250 ? 'Fits' : 'Too big');
  a.append(el('p', { className: 'hint', textContent: 'The STL file is for 3D printing apps. It holds the assembled design, so moving parts that touch will print fused together. The design file opens here again.' }), el('hr', { className: 'sep' }));
  const done = (t) => { toggle(); say(t); };
  a.append(el('div', { className: 'row' }, el('button', { className: 'strong', textContent: 'Save STL', onclick: () => { download(exportSTL(), `${fileName()}.stl`, 'model/stl'); done('Exported.'); } }),
    el('button', { textContent: 'Save design file', onclick: () => { download(JSON.stringify(design, null, 1), `${fileName()}.json`, 'application/json'); done('Design file saved.'); } }), el('button', { textContent: 'Cancel', onclick: () => done('Standing down.') })));
  toggle('ask', true); a.querySelector('button').focus();
}

// ---------- view controls ----------
function setExplode(v) { stage.explodeTo = v; $('explode').value = v; }
function setMotion(on) { stage.motion = on; if (!on) stage.spinTime = 0; $('b-run').setAttribute('aria-pressed', on); $('b-run').textContent = on ? 'Stop' : 'Run'; }
function setMeasure(on) { measuring = on ? [] : null; $('b-measure').setAttribute('aria-pressed', on); stage.gizmoOn = !on; if (on) select(null, true); else stage.select(selected); stage.setTape(); tape = null; }
let tape = null;
function clearTape() { tape = null; stage.setTape(); if (measuring) measuring = []; }
$('explode').oninput = (e) => { stage.explodeTo = Number(e.target.value); };
$('explode').onchange = () => stage.fit();
const press = (id, fn) => { $(id).onclick = () => { unlockAudio(); const t = fn(); if (t) say(t, false); }; };
press('b-run', () => OPS.motion({ on: !stage.motion })); press('b-solid', () => OPS.view({ mode: stage.solid ? 'holo' : 'solid' })); press('b-measure', () => OPS.measure()); press('b-fit', () => { stage.fit(); });
press('b-undo', OPS.undo); press('b-redo', OPS.redo); press('b-export', () => { const t = OPS.export(); say(t); }); press('b-sleep', () => { sleep(); });
press('b-designs', () => { if ($('menu').hidden) openMenu(); else toggle(); });
press('b-sound', () => { sound.on = sound.voice = !sound.on; $('b-sound').setAttribute('aria-pressed', sound.on); if (!sound.on && 'speechSynthesis' in window) speechSynthesis.cancel(); store.set('sound', sound.on); });
$('name').onchange = (e) => change(() => { design.name = e.target.value.trim().slice(0, 40) || 'Untitled'; });
$('cmd').onsubmit = (e) => { e.preventDefault(); unlockAudio(); const l = $('line'), t = l.value; l.value = ''; command(t); };

// ---------- mouse and touch ----------
const at = (e) => [e.clientX / innerWidth, e.clientY / innerHeight];
let drag = null, press0 = null;
const view = $('view');
view.addEventListener('pointerdown', (e) => {
  toggle(); document.activeElement?.blur?.(); press0 = [e.clientX, e.clientY];
  if (e.button !== 0 || measuring || (stage.gizmo.object && stage.gizmo.axis)) return;
  const h = stage.hit(...at(e)); if (!h) return;
  select(h.id); stage.orbit.enabled = false; stage.gizmo.enabled = false;
  drag = { g: stage.grab(h.id, ...at(e), e.shiftKey ? 'lift' : 'bench'), pointer: e.pointerId, moved: false }; view.setPointerCapture(e.pointerId);
}, true);
view.addEventListener('pointermove', (e) => {
  if (drag && e.pointerId === drag.pointer) {
    if (!drag.moved && Math.hypot(e.clientX - press0[0], e.clientY - press0[1]) < 5) return;
    drag.moved = true; if (drag.g) stage.dragTo(drag.g, ...at(e)); return;
  }
  if (!e.buttons) { const h = stage.hit(...at(e))?.id ?? null; if (h !== stage.hovered) { stage.hovered = h; stage.paint(); view.style.cursor = h ? 'grab' : ''; } }
});
function drop(id, moved) {
  const pos = stage.restPosition(id); stage.release(id);
  if (moved) change(() => { part(id).pos = pos; }); else stage.placeAll();
}
function up(e) {
  const click = press0 && Math.hypot(e.clientX - press0[0], e.clientY - press0[1]) < 5; press0 = null;
  if (drag) { const d = drag; drag = null; stage.orbit.enabled = stage.gizmo.enabled = true; if (d.g && part(d.g.id)) drop(d.g.id, d.moved && e.type === 'pointerup'); return; }
  if (!click || e.type !== 'pointerup') return;
  const h = stage.hit(...at(e));
  if (measuring) {
    if (!h) return; if (measuring.length === 2) measuring = [];
    measuring.push(stage.snapPoint(h)); play('pick'); stage.setTape(...measuring);
    if (measuring.length === 2) { const [a, b] = measuring; tape = { at: a.clone().add(b).multiplyScalar(0.5), mm: a.distanceTo(b) }; say(`${fmt(tape.mm)} mm.`); } else tape = null;
  } else if (!h && !stage.gizmo.axis) select(null, true);
}
view.addEventListener('pointerup', up); view.addEventListener('pointercancel', up);
let turned = false;
stage.gizmo.addEventListener('mouseDown', () => { const n = stage.nodes.get(selected); if (n) n.held = true; turned = false; });
stage.gizmo.addEventListener('objectChange', () => { turned = true; });
stage.gizmo.addEventListener('mouseUp', () => {
  const n = stage.nodes.get(selected), p = part(); if (!n || !p) return;
  const pos = stage.restPosition(selected), r = n.group.rotation; n.held = false;
  if (turned) change(() => { if (stage.gizmo.mode === 'rotate') p.rot = [r.x, r.y, r.z].map((v) => Math.round(THREE.MathUtils.radToDeg(v) * 10) / 10); else p.pos = pos; });
});
addEventListener('keydown', (e) => {
  if (asleep) return;
  if (e.key === 'Escape') { if (!$('menu').hidden || !$('ask').hidden) toggle(); else if (measuring) setMeasure(false); else select(null, true); return; }
  if (e.target.closest?.('input,select')) return;
  const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && k === 'z') { e.preventDefault(); say(e.shiftKey ? OPS.redo() : OPS.undo(), false); } else if (ctrl && k === 'y') { e.preventDefault(); say(OPS.redo(), false); }
  else if (ctrl && k === 'd') { e.preventDefault(); say(OPS.duplicate(), false); } else if (ctrl && k === 's') { e.preventDefault(); say(OPS.save({}), false); }
  else if (ctrl || e.altKey) return; else if (k === 'delete' || k === 'backspace') say(OPS.delete(), false);
  else if (k === 'r') { stage.gizmo.setMode(stage.gizmo.mode === 'rotate' ? 'translate' : 'rotate'); drawInfo(); } else if (k === 'f') stage.fit(); else if (k === 'm') say(OPS.measure(), false);
  else if (k === '/') { e.preventDefault(); $('line').focus(); }
});

// ---------- hand control ----------
const handview = $('handview'), hx = handview.getContext('2d');
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
const grip = [{}, {}]; let spread = null, aimed = null, lastTell = 0;
function onHands(list) {
  const W = innerWidth, H = innerHeight; hx.clearRect(0, 0, W, H);
  const both = list.every((h) => h.seen && h.pinch) && list.length === 2;
  if (both) {
    // Two pinches moving apart pull the design apart, and moving together closes it.
    const d = Math.hypot((list[0].x - list[1].x) * (W / H), list[0].y - list[1].y);
    if (!spread) { grip.forEach(letGo); spread = { d, from: stage.explodeTo }; } else setExplode(Math.min(1, Math.max(0, spread.from + (d - spread.d) * 1.3)));
  } else if (spread) { spread = null; grip.forEach((g) => { g.wait = true; }); stage.fit(); }
  aimed?.classList.remove('aim'); aimed = null;
  list.forEach((h, i) => {
    const g = grip[i]; if (!h.seen) { letGo(g); g.was = false; return; }
    const x = h.x * W, y = h.y * H, ui = document.elementFromPoint(x, y)?.closest('button');
    if (!h.pinch) g.wait = false;
    if (ui && !h.pinch) { aimed = ui; ui.classList.add('aim'); }
    if (h.pinch && !spread && !g.wait) {
      if (!g.was) {
        g.x = h.x; g.y = h.y;
        if (ui) ui.click(); else if (!drag) { const t = stage.hit(h.x, h.y); if (t) { select(t.id); g.g = stage.grab(t.id, h.x, h.y, 'free'); g.moved = false; } else g.turn = true; }
      } else if (g.g) { if (Math.hypot(h.x - g.x, h.y - g.y) > 0.01) g.moved = true; if (g.moved) stage.dragTo(g.g, h.x, h.y); }
      else if (g.turn) { turnView((h.x - g.x) * 4, (h.y - g.y) * 2.4); g.x = h.x; g.y = h.y; }
    } else if (!h.pinch) letGo(g);
    g.was = h.pinch;
    hx.strokeStyle = 'rgba(72,220,255,.42)'; hx.lineWidth = 1.5; hx.beginPath();
    const vw = $('cam').videoWidth || 640, vh = $('cam').videoHeight || 480, s = Math.max(W / vw, H / vh), ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
    const q = h.p.map(([a, b]) => [a * vw * s + ox, b * vh * s + oy]);
    for (const [a, b] of BONES) { hx.moveTo(...q[a]); hx.lineTo(...q[b]); } hx.stroke();
    hx.strokeStyle = h.pinch ? '#ffc46b' : '#a6f3ff'; hx.lineWidth = 2.5; hx.beginPath(); hx.arc(x, y, h.pinch ? 9 : 17, 0, 7); hx.stroke();
  });
  if (performance.now() - lastTell > 1000) { lastTell = performance.now(); $('b-hands').title = `Each look takes ${Math.round(hands.ms)} ms on the ${hands.delegate === 'GPU' ? 'graphics chip' : 'processor'}`; }
}
function letGo(g) { if (g.g) { const id = g.g.id; if (part(id)) drop(id, g.moved); } g.g = null; g.turn = false; }
function turnView(dx, dy) {
  const o = stage.orbit, s = new THREE.Spherical().setFromVector3(stage.cam.position.clone().sub(o.target));
  s.theta -= dx; s.phi = Math.min(o.maxPolarAngle, Math.max(0.1, s.phi - dy)); stage.cam.position.setFromSpherical(s).add(o.target);
}
const hands = new Hands($('cam'), onHands); let handsBusy = false;
async function setHands(on) {
  if (handsBusy) return; handsBusy = true; $('b-hands').disabled = true;
  try {
    if (on) { say('Starting hand control.', false); await hands.start(); say('Hand control is on. Pinch a part to grab it, pinch empty space to turn the view, pinch with both hands and spread to pull it apart.', false); }
    else { hands.stop(); grip.forEach(letGo); aimed?.classList.remove('aim'); spread = null; hx.clearRect(0, 0, innerWidth, innerHeight); }
    document.body.classList.toggle('hands', on); $('b-hands').setAttribute('aria-pressed', on);
  } catch (e) {
    console.error(e); play('no');
    say(e.name === 'NotAllowedError' ? 'The camera is blocked for this page, so hand control stays off.' : e.name === 'NotFoundError' ? "I can't find a camera." : `Hand control didn't start: ${e.message}`, false);
  } finally { handsBusy = false; $('b-hands').disabled = false; }
}
$('b-hands').onclick = () => setHands(!hands.running);

// ---------- waking and sleeping ----------
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const greeting = () => { const h = new Date().getHours(); return h < 5 ? 'Burning the midnight oil, sir. The workshop is ready.' : h < 12 ? 'Good morning, sir. The workshop is ready.' : h < 18 ? 'Good afternoon, sir. The workshop is ready.' : 'Good evening, sir. The workshop is ready.'; };
let waking = false;
async function wake(quick) {
  if (!asleep || waking) return; waking = true;
  unlockAudio(); stopListening(); play('boot');
  document.body.classList.add('booting'); document.body.classList.remove('asleep'); $('sleepnote').textContent = 'Waking up';
  // Real readings, not made-up ones.
  const gl = stage.r.getContext(), saved = Object.keys(store.get('designs', {})).length;
  const lines = [['Hologram renderer', gl.isContextLost() ? 'not available' : 'ready'], ['Parts on the bench', design.parts.length], ['Saved designs', saved], ['Hand control', 'off'], ['Cyrus link', host.ask || embedded ? 'connected' : 'not connected']];
  $('bootlog').replaceChildren();
  for (const [a, b] of lines) { if (!quick) await wait(330); $('bootlog').append(el('li', {}, el('span', { textContent: a }), el('b', { textContent: b }))); }
  if (!quick) await wait(600);
  asleep = false; waking = false; document.body.classList.remove('booting');
  for (const n of stage.nodes.values()) n.reveal = -5;
  stage.fit(); say(greeting()); emit('wake'); $('bootlog').replaceChildren();
}
function sleep() {
  if (asleep) return; asleep = true; toggle(); setMeasure(false); if (hands.running) setHands(false); play('close');
  document.body.classList.add('asleep'); $('sleepnote').textContent = 'Click the ring to wake it'; emit('sleep');
  if (store.get('clap', false)) setClap(true);
}
async function setClap(on) {
  const b = $('b-clap');
  if (on) { try { await listenForClaps(() => wake()); if (!asleep) stopListening(); else $('sleepnote').textContent = 'Listening for two claps. Or click the ring'; } catch { on = false; $('sleepnote').textContent = 'The microphone is blocked or missing. Click the ring instead'; } }
  else { stopListening(); $('sleepnote').textContent = 'Click the ring to wake it'; }
  b.setAttribute('aria-pressed', on); store.set('clap', on);
}
$('wake').onclick = () => wake(); $('b-clap').onclick = () => setClap(!isListening());

// ---------- drawing loop: 60 a second while something moves, 30 when idle, none when hidden or asleep ----------
let last = 0, busyUntil = 0; const labelBox = $('labels');
for (const t of ['pointermove', 'wheel', 'keydown']) addEventListener(t, () => { busyUntil = performance.now() + 700; }, { passive: true });
function labels() {
  const list = part() && !measuring ? stage.dimension(selected) : (stage.box.visible = false, []);
  const all = [...list.map((l) => ({ ...l, c: '' })), ...(tape ? [{ ...tape, c: 'tape' }] : [])];
  while (labelBox.children.length > all.length) labelBox.lastChild.remove(); while (labelBox.children.length < all.length) labelBox.append(el('span'));
  all.forEach((l, i) => { const s = labelBox.children[i], p = stage.project(l.at), t = `${fmt(l.mm)} mm`; if (s.textContent !== t) s.textContent = t; s.className = l.c; s.style.transform = `translate(${p.x.toFixed(1)}px,${(p.y - (l.c ? 24 : 0)).toFixed(1)}px) translate(-50%,-50%)`; s.style.visibility = p.ok ? '' : 'hidden'; });
}
export function frame(dt) { stage.tick(dt); labels(); }
function loop(t) {
  requestAnimationFrame(loop);
  if (paused || asleep || document.hidden) { last = t; return; }
  const gap = drag || stage.fly || stage.motion || hands.running || t < busyUntil || stage.explode !== stage.explodeTo ? 15 : 32;
  if (t - last < gap) return; const dt = Math.min(0.1, (t - last) / 1000); last = t; frame(dt);
}
function size() {
  const w = innerWidth, h = innerHeight; if (!w || !h) return;
  // Centre the bench in the space the side panels leave free.
  const right = w > 560 ? $('info').offsetWidth + 16 : 0, left = w > 560 ? $('rail').offsetWidth + 16 : 0;
  stage.usable = (w - left - right) / w; stage.resize(w, h, (right - left) / 2);
  $('info').style.top = w > 560 ? `${$('top').offsetHeight + 8}px` : ''; handview.width = w; handview.height = h;
}
addEventListener('resize', size);

// ---------- the interface Cyrus uses ----------
const api = {
  version: 1, run, command, getState, wake, sleep, exportSTL,
  setHost(h) { host = h || {}; }, pause() { paused = true; if (hands.running) setHands(false); }, resume() { paused = false; },
  step: frame, types: Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [k, v.dims])), ops: Object.keys(OPS), presets: Object.keys(PRESETS),
};
window.CyrusWorkshop = api;
addEventListener('message', async (e) => {
  if (!embedded || e.source !== window.parent || e.origin !== location.origin || e.data?.target !== 'cyrus-workshop') return;
  const { id, method, args = [] } = e.data; if (!['run', 'command', 'getState', 'wake', 'sleep', 'pause', 'resume'].includes(method)) return;
  const result = await api[method](...args); window.parent.postMessage({ source: 'cyrus-workshop', id, result: result ?? null }, location.origin);
});

size();
sound.on = sound.voice = store.get('sound', embedded); $('b-sound').setAttribute('aria-pressed', sound.on);
const keep = store.get('current', null); design = keep?.parts?.length ? cleanDesign(keep) : cleanDesign(PRESETS.core());
refresh(); stage.fit(true); stage.tick(0.01);
requestAnimationFrame(loop);
emit('ready');
