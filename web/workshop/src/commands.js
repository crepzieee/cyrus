// Turns plain sentences into workshop operations. No AI model involved, so it is instant.
// Returns { ops: [...] } or null when the sentence isn't understood.
const WORDS = {
  box: 'box', cube: 'box', block: 'box', brick: 'box',
  cylinder: 'cylinder', rod: 'cylinder', shaft: 'cylinder', pole: 'cylinder', disc: 'cylinder', disk: 'cylinder', pin: 'cylinder',
  tube: 'tube', pipe: 'tube', sphere: 'sphere', ball: 'sphere', cone: 'cone',
  ring: 'ring', torus: 'ring', donut: 'ring', gear: 'gear', cog: 'gear', plate: 'plate', panel: 'plate',
  hex: 'hex', hexagon: 'hex', nut: 'hex',
};
const NUM = '(\\d+(?:\\.\\d+)?)';
const UNIT = '(?:\\s*(mm|millimet(?:er|re)s?|cm|centimet(?:er|re)s?|in|inch(?:es)?|"))?';
const SPOKEN = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, sixteen: 16, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, eighty: 80, hundred: 100 };

const toMm = (n, u) => Number(n) * (!u ? 1 : /^c/.test(u) ? 10 : /^(in|")/.test(u) ? 25.4 : 1);

function sizes(t, type) {
  const d = {};
  const grab = (re, key) => { const m = t.match(re); if (m) { d[key] = toMm(m[1], m[2]); t = t.replace(m[0], ' '); } };
  const cross = t.match(new RegExp(`${NUM}${UNIT}\\s*(?:x|by|×)\\s*${NUM}${UNIT}(?:\\s*(?:x|by|×)\\s*${NUM}${UNIT})?`));
  if (cross) {
    const u = cross[6] || cross[4] || cross[2];
    const v = [[1, 2], [3, 4], [5, 6]].filter(([i]) => cross[i]).map(([i, j]) => toMm(cross[i], cross[j] || u));
    if (type === 'box' || type === 'plate') { [d.w, d.d] = v; if (v[2]) d.h = v[2]; }
    else if (type === 'tube' && v[2]) [d.dia, d.bore, d.h] = v;
    else if (type === 'hex') [d.across, d.h] = v;
    else [d.dia, d.h] = v;
    t = t.replace(cross[0], ' ');
  }
  const teeth = t.match(/(\d+)[\s-]*(?:teeth|tooth)/);
  if (teeth) { d.teeth = Number(teeth[1]); t = t.replace(teeth[0], ' '); }
  // People say either "40 mm tall" or "height 40". Whichever comes first sets how the rest is read.
  const names = [['bore', 'bore|hole'], ['h', 'tall|high|height|long|length|deep|thick|thickness'], ['w', 'wide|width'], ['dia', 'diameter|across'], ['rad', 'radius']];
  const label = t.search(/\b(height|length|thickness|width|diameter|radius|bore)\b/), first = t.search(/\d/);
  for (const [key, words] of names) {
    const before = new RegExp(`\\b(?:${words})\\b\\s*(?:of\\s*|is\\s*)?${NUM}${UNIT}`), after = new RegExp(`${NUM}${UNIT}\\s*(?:${words})\\b`);
    for (const re of label >= 0 && label < first ? [before, after] : [after, before]) if (!(key in d)) grab(re, key);
  }
  if (d.rad) { d.dia = d.rad * 2; delete d.rad; }
  grab(new RegExp(`${NUM}${UNIT}`), '_main');
  return d;
}

function fit(type, d) {
  const main = d._main; delete d._main;
  if (type === 'box' || type === 'plate') {
    if (d.dia) { d.w = d.w ?? d.dia; delete d.dia; }
    if (main) { if (type === 'box' && !d.w && !d.h && !d.d) d.w = d.h = d.d = main; else { d.w = d.w ?? main; d.d = d.d ?? main; } }
    if (type === 'plate' && d.bore) { d.hole = d.bore; delete d.bore; }
  } else if (type === 'gear') {
    const want = d.dia ?? d.w ?? main; delete d.dia; delete d.w;
    const teeth = d.teeth ?? (want ? Math.max(8, Math.round(want / 2) - 2) : 20);
    d.teeth = teeth; if (want) d.module = want / (teeth + 2);
  } else if (type === 'hex') {
    d.across = d.across ?? d.dia ?? d.w ?? main; delete d.dia; delete d.w;
  } else {
    d.dia = d.dia ?? d.w ?? main; delete d.w;
    if (type === 'tube' && d.dia && !d.bore) d.bore = d.dia * 0.8;
    if (type === 'ring' && d.h) { d.thick = d.h; delete d.h; }
    else if (type === 'ring' && d.dia) d.thick = Math.max(1, d.dia * 0.1);
  }
  for (const k of Object.keys(d)) if (d[k] === undefined) delete d[k];
  return d;
}

export function parse(text) {
  let t = ` ${text.toLowerCase().replace(/[!?,;]/g, ' ').replace(/\.(?!\d)/g, ' ')} `;
  t = t.replace(/\b(cyrus|please|can you|could you|for me|hey|okay|ok|alright|let's|lets|now|just)\b/g, ' ');
  t = t.replace(/\b[a-z]+\b/g, (w) => (Object.hasOwn(SPOKEN, w) && w !== 'one' ? SPOKEN[w] : w)).replace(/\s+/g, ' ');
  const has = (re) => re.test(t);
  const one = (op) => ({ ops: [op] });
  const num = t.match(new RegExp(`${NUM}${UNIT}`));

  if (has(/\bundo\b/)) return one({ op: 'undo' });
  if (has(/\bredo\b/)) return one({ op: 'redo' });
  if (has(/\b(go to sleep|sleep|stand ?by|power down|shut down)\b/)) return one({ op: 'sleep' });
  const save = text.match(/\bsave(?: (?:it|this|that))?(?: as (.+?))?[.!]?\s*$/i);
  if (save) return one({ op: 'save', name: save[1]?.trim() });
  const saved = text.match(/\bopen (?:my |the )?(?:design )?(?:called )?(.+?)[.!]?\s*$/i);

  for (const [re, name] of [[/power core|reactor/, 'core'], [/\bdrone|quadcopter/, 'drone'], [/gear ?box/, 'gearbox'], [/robot(ic)? arm/, 'arm']])
    if (has(re) && has(/\b(load|open|show|build|make|bring|pull up|give)\b/)) return one({ op: 'preset', name });
  if (saved) return one({ op: 'open', name: saved[1].trim() });

  if (has(/\b(explode|exploded|pull (it |this |that )?apart|take (it |this |that )?apart|break (it )?(down|apart)|expand)\b/)) return one({ op: 'explode', amount: 1 });
  if (has(/\b(collapse|put (it |this |that )?(back )?together|assemble|close it up)\b/)) return one({ op: 'explode', amount: 0 });
  if (has(/\b(stop|freeze|hold it)\b/)) return one({ op: 'motion', on: false });
  if (has(/\bspin\b/) || has(/\bmake (it|this|that) (turn|spin)/)) return one({ op: 'motion', on: true, rpm: num ? Number(num[1]) : 20 });
  if (has(/\b(run it|run|start it|turn it on|simulate|animate)\b/)) return one({ op: 'motion', on: true });
  if (has(/\b(x-?ray|hologram view|see through)\b/)) return one({ op: 'view', mode: 'holo' });
  if (has(/\bsolid view|show (it )?solid\b/)) return one({ op: 'view', mode: 'solid' });
  if (has(/\b(how (heavy|big|much)|weigh|weight|mass|what size)\b/)) return one({ op: 'report' });
  if (has(/\bmeasure\b/)) return one({ op: 'measure' });
  if (has(/\b(export|print|stl)\b/)) return one({ op: 'export' });
  if (has(/\b(reset|fit|cent(re|er)) (the )?(view|camera)|zoom to fit\b/)) return one({ op: 'fit' });
  if (has(/\b(clear|delete|remove|wipe) (the )?(everything|all|bench|it all)\b|start over|new design/)) return one({ op: 'clear' });
  if (has(/\b(delete|remove|get rid of|trash|bin)\b/)) return one({ op: 'delete' });
  if (has(/\b(duplicate|copy|clone)\b/)) return one({ op: 'duplicate' });

  // "drill a 10 mm hole": a cylinder that cuts through the selected part
  const other = Object.keys(WORDS).some((w) => new RegExp(`\\b${w}s?\\b`).test(t));
  if (has(/\b(drill|cut|make|add|put|punch)\b/) && has(/\bholes?\b/) && !other) {
    if (has(/\b(it|this|that) (into )?(a |an )?(hole|cutter)/) && !num) return one({ op: 'mode', mode: 'cut' });
    return one({ op: 'drill', dia: num ? toMm(num[1], num[2]) : 6 });
  }
  if (has(/\bmake (it|this|that) solid\b/)) return one({ op: 'mode', mode: 'solid' });

  const turn = t.match(new RegExp(`\\b(?:rotate|turn|tilt|tip)\\b.*?${NUM}`));
  if (turn) return one({ op: 'rotate', axis: has(/\btilt|tip|forward|back/) ? 'x' : has(/\bsideways|roll/) ? 'z' : 'y', deg: Number(turn[1]) * (has(/\b(left|anti-?clockwise|counter)/) ? 1 : has(/\bright|clockwise/) ? -1 : 1) });
  const mv = t.match(/\b(?:move|shift|nudge|raise|lift|lower|slide)\b/);
  if (mv) {
    const n = num ? toMm(num[1], num[2]) : 10;
    const by = [0, 0, 0];
    if (has(/\b(up|raise|lift)\b/)) by[1] = n; else if (has(/\b(down|lower)\b/)) by[1] = -n;
    else if (has(/\bleft\b/)) by[0] = -n; else if (has(/\bright\b/)) by[0] = n;
    else if (has(/\bback(wards?)?\b/)) by[2] = -n; else if (has(/\b(forwards?|front|closer)\b/)) by[2] = n;
    else return null;
    return one({ op: 'move', by });
  }

  // "make the gear 24 teeth" changes the gear that is already there
  const the = t.match(/\b(?:make|set|change) the (\w+)/);
  if (the && Object.hasOwn(WORDS, the[1])) {
    const next = parse(t.replace(the[0], 'make it'));
    return next && next.ops[0].op !== 'add' ? { ops: [{ op: 'select', type: WORDS[the[1]] }, ...next.ops] } : null;
  }
  if (has(/\b(it|this|that)\b/) || has(/\b(bigger|smaller|taller|shorter|wider|narrower)\b/)) {
    const change = [[/taller|higher|longer|thicker/, 'h', 1], [/shorter|thinner/, 'h', -1], [/wider|fatter/, 'wide', 1], [/narrower|slimmer/, 'wide', -1]];
    if (has(/\b(twice|double)\b/)) return one({ op: 'scale', by: 2 });
    if (has(/\bhalf\b/)) return one({ op: 'scale', by: 0.5 });
    if (has(/\bbigger|larger\b/) && !num) return one({ op: 'scale', by: 1.25 });
    if (has(/\bsmaller\b/) && !num) return one({ op: 'scale', by: 0.8 });
    for (const [re, key, sign] of change) if (has(re)) return one({ op: 'grow', key, by: num ? sign * toMm(num[1], num[2]) : undefined, factor: num ? undefined : 1 + 0.25 * sign });
    if (!other && num && has(/\b(make|set|change)\b/)) {
      const teeth = t.match(/(\d+)[\s-]*(?:teeth|tooth)/);
      if (teeth) return one({ op: 'resize', dims: { teeth: Number(teeth[1]) } });
      const key = has(/tall|high|height|thick|long/) ? 'h' : has(/deep|depth/) ? 'd' : 'wide';
      return one({ op: 'resize', dims: { [key]: toMm(num[1], num[2]) } });
    }
  }

  if (has(/\b(add|make|create|build|give|put|place|new|draw|need|want|a|an|another|\d+)\b/)) {
    // The last shape word wins: "a gear with a shaft" is unclear, "steel box" is not.
    let best = null;
    for (const [w, type] of Object.entries(WORDS)) {
      const i = t.search(new RegExp(`\\b${w}(?:e?s)?\\b`));
      if (i >= 0 && (!best || i < best.i)) best = { i, type, w };
    }
    if (best) {
      const count = t.match(new RegExp(`\\b(\\d+)\\s+(?:\\w+\\s+)?${best.w}(?:e?s)\\b`));
      let rest = t, n = 1;
      if (count && Number(count[1]) <= 12) { n = Number(count[1]); rest = t.replace(count[1], ' '); }
      const dims = fit(best.type, sizes(rest, best.type));
      return { ops: Array.from({ length: n }, () => ({ op: 'add', type: best.type, dims })) };
    }
  }
  return null;
}
