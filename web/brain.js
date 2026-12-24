// The brain, drawn by the graphics chip so the processor stays free for the model.
// At rest it is a clenched, floating cluster. When it works it unfolds into a full
// brain, and a different region lights up for each job. The rings and the haze show
// what the AI is doing. Each stored passage belongs to a fixed cell, and only
// passages that were really found turn white.
"use strict";
const Brain = (() => {
  const canvas = document.getElementById("brain");
  // Moves unless switched off with the checkbox. The choice is remembered.
  const calm = false; // it always moves, whatever the Windows animation setting says

  // ring and haze colour, signals per second, ring speed, how lively and how far unfolded
  // the body is, ring searchlight, and which lobes (numbered as in LOBES) light up
  const STATES = {
    idle:      { color: [0.45, 0.62, 1.0], rate: 2,  spin: 0.05, life: 0.0, open: 0, sweep: 0, lit: [] },
    searching: { color: [0.15, 1.0, 0.85], rate: 22, spin: 0.35, life: 0.6, open: 1, sweep: 1, lit: [2, 6] },
    thinking:  { color: [1.0, 0.52, 0.2],  rate: 34, spin: 0.7,  life: 1.0, open: 1, sweep: 0, lit: [0, 4] },
    writing:   { color: [1.0, 0.84, 0.3],  rate: 14, spin: 0.25, life: 0.5, open: 1, sweep: 0, lit: [3] },
    checking:  { color: [0.4, 1.0, 0.42],  rate: 16, spin: 0.35, life: 0.4, open: 1, sweep: 1, lit: [1] },
    learning:  { color: [0.72, 0.5, 1.0],  rate: 24, spin: 0.35, life: 0.6, open: 1, sweep: 0, lit: [2, 5] },
    listening: { color: [0.25, 0.85, 1.0], rate: 6,  spin: 0.12, life: 0.2, open: 1, sweep: 0, lit: [5] },
    speaking:  { color: [1.0, 0.5, 0.85],  rate: 14, spin: 0.25, life: 0.4, open: 1, sweep: 0, lit: [3, 4] },
    error:     { color: [1.0, 0.24, 0.2],  rate: 0,  spin: 0.0,  life: 0.0, open: 0, sweep: 0, lit: [] },
  };

  // ---- Shape: overlapping lobes. Always the same, so a passage keeps its cell.
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const mix = (a, b, t) => a + (b - a) * t;
  const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const CYAN = [0.2, 0.92, 1.0], SKY = [0.3, 0.68, 1.0], BLUE = [0.16, 0.4, 1.0], AQUA = [0.25, 1.0, 0.8],
        ICE = [0.42, 0.8, 1.0], INDIGO = [0.42, 0.38, 1.0], VIOLET = [0.72, 0.4, 1.0];
  // centre, radius, share of the cells, how hollow (0 solid, 1 shell), dot colours
  const LOBES = [
    { c: [0.02, 0.02, 0.0],    r: [0.62, 0.58, 0.55], n: 0.34, hollow: 0.35, tint: [SKY, CYAN, BLUE, INDIGO] },
    { c: [-0.24, 0.46, -0.05], r: [0.42, 0.33, 0.4],  n: 0.15, hollow: 0.45, tint: [CYAN, ICE, AQUA] },
    { c: [-0.46, 0.08, 0.12],  r: [0.33, 0.42, 0.38], n: 0.13, hollow: 0.45, tint: [SKY, BLUE, CYAN] },
    { c: [0.74, 0.02, -0.12],  r: [0.29, 0.34, 0.3],  n: 0.12, hollow: 0.35, tint: [ICE, SKY, VIOLET] },
    { c: [0.4, 0.42, 0.18],    r: [0.27, 0.24, 0.28], n: 0.08, hollow: 0.4,  tint: [AQUA, CYAN] },
    { c: [0.12, -0.56, 0.1],   r: [0.38, 0.29, 0.36], n: 0.12, hollow: 0.0,  tint: [BLUE, INDIGO] },
    { c: [-0.5, -0.44, 0.1],   r: [0.32, 0.29, 0.32], n: 0.06, hollow: 0.92, tint: [ICE, SKY] },
  ];
  const HUBS = [ // bright points that fine lines fan out from
    { p: [0.14, -0.56, 0.2], reach: 0.95, lines: 520 }, { p: [-0.52, -0.44, 0.2], reach: 0.5, lines: 150 },
    { p: [0.0, 0.1, 0.1], reach: 0.7, lines: 340 },     { p: [-0.3, 0.42, 0.1], reach: 0.5, lines: 200 },
    { p: [0.7, 0.0, -0.05], reach: 0.5, lines: 200 },   { p: [0.36, 0.36, 0.15], reach: 0.45, lines: 150 },
    { p: [-0.42, 0.06, -0.2], reach: 0.5, lines: 150 }, { p: [0.2, -0.1, -0.35], reach: 0.6, lines: 180 },
  ];
  function inLobe(l, out = 0) { // out > 0 puts the point just outside the surface
    const a = rnd() * 6.2832, u = rnd() * 2 - 1, r = Math.sqrt(1 - u * u), d = [r * Math.cos(a), u, r * Math.sin(a)];
    const bump = 1 + 0.07 * Math.sin(9 * d[0] + 4 * d[1]) + 0.05 * Math.sin(11 * d[1] - 7 * d[2]);
    const depth = out ? 1 + out * rnd() * rnd() : Math.cbrt(mix(l.hollow ** 3, 1, rnd()));
    const p = d.map((v, i) => l.c[i] + v * l.r[i] * depth * bump);
    p.region = LOBES.indexOf(l); unfold(p);
    return p;
  }
  // The lumpy cluster has more points in some directions than others. This spreads directions
  // evenly over a sphere, in order, so the unfolded brain has no bald patches.
  const BANDS = 12, polar = (d) => [d[0], Math.atan2(d[2], d[1])];
  let sample = null;
  const rank = (list, v) => { let a = 0, b = list.length; while (a < b) { const m = (a + b) >> 1; if (list[m] < v) a = m + 1; else b = m; } return a / list.length; };
  function even(d) {
    if (!sample) return d; // still measuring
    const [x, a] = polar(d), along = rank(sample.x, x), band = along * BANDS - 0.5;
    const low = Math.max(0, Math.floor(band)), high = Math.min(BANDS - 1, low + 1), f = Math.max(0, Math.min(1, band - low));
    const angle = (mix(rank(sample.a[low], a), rank(sample.a[high], a), f) * 2 - 1) * Math.PI, nx = along * 1.98 - 0.99, r = Math.sqrt(1 - nx * nx);
    return [nx, r * Math.cos(angle), r * Math.sin(angle)];
  }
  function measure() {
    const all = [];
    while (all.length < 6000) { const p = inLobe(pick()); if (p.region !== 6 && !(p.region === 5 && p[1] < -0.68)) { const r = Math.hypot(...p) || 1; all.push(polar(p.map((v) => v / r))); } }
    all.sort((a, b) => a[0] - b[0]); const n = all.length / BANDS;
    sample = { x: all.map((v) => v[0]), a: Array.from({ length: BANDS }, (_, i) => all.slice(i * n, (i + 1) * n).map((v) => v[1]).sort((a, b) => a - b)) };
  }
  // Where a point goes when the cluster unfolds: x is front to back, y up, z left to right.
  // Neighbours stay neighbours, so the web stretches instead of tangling.
  function unfold(p, tight = 4) {
    const l = LOBES[p.region], half = p[2] < 0 ? -1 : 1;
    p.ridge = 0.6;
    if (p.region === 6) { // cerebellum, low at the back, with fine level folds
      const q = p.map((v, i) => (v - l.c[i]) / l.r[i]);
      p.ridge = 0.35 + 0.65 * Math.abs(Math.sin(q[1] * 9));
      return (p.b = [-0.64 + q[0] * 0.27, -0.47 + q[1] * 0.17, q[2] * 0.38]);
    }
    if (p.region === 5 && p[1] < -0.68) { // stem
      const f = Math.min(1, (-0.68 - p[1]) / 0.2);
      return (p.b = [-0.27 - 0.1 * f + (p[0] - 0.12) * 0.22, -0.42 - 0.42 * f, (p[2] - 0.1) * 0.22]);
    }
    const r = Math.hypot(...p) || 1; let d = even(p.map((v) => v / r));
    // Winding folds: points gather on bright ridges and leave dark grooves between them.
    const fold = ([x, y, z]) => Math.sin(13 * x + 3.4 * Math.sin(5.2 * y + half) + 2.6 * Math.sin(5.5 * z + 2 * x) + 5 * y);
    for (let step = 0; step < tight; step++) {
      const f = fold(d), up = f < 0 ? -1 : 1;
      d = d.map((v, i) => v + 0.0005 * up * (fold(d.map((w, j) => (i === j ? w + 0.01 : w))) - f) / 0.01);
      const n = Math.hypot(...d); d = d.map((v) => v / n);
    }
    const [x, y, z] = d;
    p.ridge = Math.abs(fold(d)) ** 1.5;
    const depth = (0.9 + 0.1 * Math.min(1, r / 0.5)) * (0.9 + 0.12 * p.ridge);
    let high = y * depth * 0.76 + 0.1;
    if (high < -0.12) high = -0.12 + (high + 0.12) * 0.5; // flatter underneath
    const front = x * depth * 1.04;
    return (p.b = [front, high - (x > 0.55 ? (x - 0.55) * 0.12 : 0), half * (0.05 + Math.abs(z) * depth * 0.66)]);
  }
  const inside = (p, l, k) => l.c.reduce((s, c, i) => s + ((p[i] - c) / (l.r[i] * k)) ** 2, 0) < 1;
  function pick() { let x = rnd(); for (const l of LOBES) if ((x -= l.n) <= 0) return l; return LOBES[0]; }

  const CELLS = 1250, WEB = 7000, FRINGE = 1500;
  const cells = [], web = [], points = [], lines = []; // points and lines are what the graphics chip gets
  const spot = (p) => [...p, ...p.b, p.region, p.ridge]; // both shapes, its lobe, and how much it stands out
  const addPoint = (p, color, alpha, size, soft) => points.push(...spot(p), ...color, alpha, size, soft);
  const addLine = (a, b, c, alphaA, alphaB) => lines.push(...spot(a), ...c, alphaA, ...spot(b), ...c, alphaB);
  measure();
  for (const h of HUBS) {
    h.p.region = LOBES.reduce((best, l, i) => (gap(h.p, l.c) < gap(h.p, LOBES[best].c) ? i : best), 0);
    unfold(h.p); h.p.ridge = 1;
  }

  for (let i = 0; i < WEB; i++) web.push(inLobe(pick()));
  for (let i = 0; i < CELLS; i++) {
    const l = pick();
    cells.push({ p: inLobe(l), color: l.tint[Math.floor(rnd() * l.tint.length)], size: 3.4 + 2.6 * rnd() * rnd(), heat: 0, lock: 0 });
  }
  for (let i = 0; i < 90; i++) { // haze that fills the body
    const l = pick(); if (l.hollow < 0.9) addPoint(inLobe(l), i % 3 ? [0.08, 0.3, 1.0] : [0.05, 0.6, 1.0], 0.085, 150, 1);
  }
  for (const h of HUBS) addPoint(h.p, [0.1, 0.42, 1.0], 0.2, 110, 1);
  for (const p of web) addPoint(p, rnd() < 0.3 ? [0.2, 0.75, 1.0] : [0.2, 0.42, 1.0], 0.85, 1.3 + rnd() * 0.8, 0);
  for (let i = 0; i < FRINGE; i++) {
    let p; do { p = inLobe(pick(), 0.3); } while (LOBES.some((l) => inside(p, l, 0.97)));
    addPoint(p, rnd() < 0.25 ? [0.6, 0.42, 1.0] : [0.2, 0.75, 1.0], 0.9, 1.5 + rnd() * 0.9, 0);
  }
  for (let i = 0; i < 13000; i++) { // the folds themselves, which only show once it unfolds
    const p = inLobe(pick()); unfold(p, 22); if (p.region === 6 || p.ridge < 0.9) continue;
    p.ridge = 2; addPoint(p, rnd() < 0.35 ? [0.25, 0.85, 1.0] : [0.2, 0.55, 1.0], 0.9, 1.5 + rnd() * 1.1, 0);
  }
  for (const c of cells) addPoint(c.p, c.color, 1, c.size, 0);

  const near = cells.map(({ p }, i) => cells.map((c, j) => [gap(p, c.p), j]).filter(([, j]) => j !== i)
    .sort((a, b) => a[0] - b[0]).slice(0, 5).map(([, j]) => j)); // where signals can travel
  near.forEach((to, i) => { for (const j of to.slice(0, 3)) addLine(cells[i].p, cells[j].p, [0.12, 0.5, 1.0], 0.12, 0.12); });
  for (const h of HUBS) for (let i = 0; i < h.lines; i++) {
    let p; do p = web[Math.floor(rnd() * WEB)]; while (gap(p, h.p) > h.reach);
    addLine(h.p, p, [0.12, 0.45, 1.0], 0.07, 0.09);
  }
  for (let i = 0; i < 16000; i++) { // the fine web that holds it together
    const a = web[Math.floor(rnd() * WEB)], b = web[Math.floor(rnd() * WEB)];
    if (gap(a, b) < 0.55) addLine(a, b, [0.1, 0.36, 1.0], 0.07, 0.07);
  }
  const ring = [];
  for (let a = 0; a < 6.2832; a += 0.045 + 0.05 * rnd()) {
    if (Math.sin(a * 3 + 1) + Math.sin(a * 5) * 0.6 > 1.15) continue; // uneven gaps
    ring.push(a, 1.27 + 0.02 * (rnd() - 0.5), 1.9 + rnd() * 1.4, 0);
  }
  for (const orbit of [1, 2]) for (let a = 0; a < 6.2832; a += 0.05) // two more swing out when it unfolds
    if (Math.sin(a * 2 + orbit * 2) > -0.55) ring.push(a, 1.3 + 0.08 * orbit, 1.5 + rnd(), orbit);

  // ---- Drawing
  const MOVE = `
    attribute vec3 p, b; attribute vec2 info;
    uniform float t, life, k, open, level, wave, lit[7]; uniform vec2 res, at; uniform mat3 turn;
    float glow() { return lit[int(info.x + .5)]; }
    vec3 place(out float shock) {
      float o = clamp(open * 1.7 - .7 * (.5 + .45 * p.x), 0., 1.); o = o * o * (3. - 2. * o);  // unfolds from one end
      vec3 q = p;
      q.x += 0.045 * sin(t * .43 + p.y * 2.4); q.y += 0.04 * sin(t * .37 + p.x * 2.6 + 1.);  // lobes sway on their own
      float clench = pow(.5 + .5 * sin(t * .55), 5.);                                        // squeezes, then lets go
      q *= 1.0 + 0.02 * sin(t * .55 - 1.) - 0.075 * clench * (0.6 + 0.4 * length(p));
      q = mix(q, b, o);
      q += (0.016 + 0.004 * life) * (1. - .5 * o) * vec3(sin(p.y * 5. + t), sin(p.z * 5. + t * .8 + 1.), sin(p.x * 5. + t * .9 + 2.));
      float far = length(q);
      q *= 1. + level * (.05 + .06 * sin(far * 9. - t * 11.)) + .035 * glow() * (.5 + .5 * sin(t * 3.));  // sound ripples through it
      shock = exp(-pow((far - wave) * 7., 2.)) * step(wave, 1.8);                            // a burst at each new step
      q *= 1. + .09 * shock;
      return turn * q;
    }
    float ridge() { return info.y > 1.5 ? open * open : mix(1., .07 + 1.2 * info.y * info.y, open); }
    vec4 project(vec3 q, out float s) { s = 3.4 / (3.4 - q.z); return vec4((at + q.xy * k * s) / res * 2., 0., 1.); }`;
  const SHADERS = {
    points: [`attribute vec4 c; attribute vec2 size; uniform float unit; varying vec4 col; varying float soft; ${MOVE}
      void main() { float s, shock; vec3 q = place(shock); gl_Position = project(q, s); soft = size.y; float g = glow();
        gl_PointSize = max(1., size.x * unit * s * s * mix(1. - .28 * open, 1., soft) * (1. + (1. - soft) * (.6 * g + .4 * shock + .4 * level)));
        float light = mix(mix(clamp(.72 + q.z * .5, .3, 1.), clamp(.5 + q.z * 1.1, .07, 1.1), open), 1., soft);
        vec3 rgb = mix(c.rgb, vec3(.3, 1., 1.), step(c.r, .99) * (1. - soft) * clamp(.75 * g + .5 * shock, 0., .85));
        col = vec4(rgb, min(1., c.a * light * (soft > .5 ? 1. + .9 * g : ridge() * mix(1., .62 + .7 * g, open) + .6 * shock))); }`,
      `precision mediump float; varying vec4 col; varying float soft;
      void main() { float d = length(gl_PointCoord - .5) * 2.; float a = soft > .5 ? pow(max(0., 1. - d), 2.2) : smoothstep(1., .7, d);
        gl_FragColor = vec4(col.rgb * col.a * a, soft > .5 ? 0. : col.a * a); }`],
    lines: [`attribute vec4 c; varying vec4 col; ${MOVE}
      void main() { float s, shock; vec3 q = place(shock); gl_Position = project(q, s);
        col = vec4(c.rgb, c.a * clamp(.65 + q.z * .55, .2, 1.1) * ridge() * (1. - .68 * open) * (1. + 2.2 * glow() + 3. * shock + level)); }`,
      `precision mediump float; varying vec4 col; void main() { gl_FragColor = vec4(col.rgb * col.a, 0.); }`],
    ring: [`attribute vec4 r; uniform float k, spin, sweep, unit, life, open, level, t; uniform vec2 res, at; uniform vec3 color; varying vec4 col;
      void main() { float a = r.x + spin * (r.w > 1.5 ? -1.6 : 1. + r.w), size = r.y * (1. + .06 * open);
        size += level * .13 * abs(sin(r.x * 9. + t * 5.) * sin(r.x * 4. - t * 3.));  // shows sound as a waveform
        vec3 q = vec3(cos(a), sin(a), 0.) * size; float show = 1.;
        if (r.w > .5) { float side = r.w > 1.5 ? -1. : 1., lean = 1.25 + .1 * sin(t * .4);  // the two that swing out
          q = vec3(q.x, q.y * cos(lean), q.y * sin(lean)) * (.4 + .6 * open);
          float c = cos(.5 * side), s = sin(.5 * side); q.xy = mat2(c, s, -s, c) * q.xy; show = open * (.45 + .3 * q.z); }
        float s = 3.4 / (3.4 - q.z * .6); gl_Position = vec4((at + q.xy * k * s) / res * 2., 0., 1.);
        float beam = sweep * pow(.5 + .5 * cos(r.x - spin * 3.), 14.);
        gl_PointSize = r.z * unit * s * (1. + life * .7 + beam * 1.3 + level); col = vec4(mix(color, vec3(1.), .1), (.7 + .3 * max(beam, life)) * show); }`,
      `precision mediump float; varying vec4 col;
      void main() { float a = col.a * smoothstep(1., .55, length(gl_PointCoord - .5) * 2.); gl_FragColor = vec4(col.rgb * a, 0.); }`],
    back: [`attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }`,
      `#ifdef GL_FRAGMENT_PRECISION_HIGH
      precision highp float;
      #else
      precision mediump float;
      #endif
      uniform vec2 res, at; uniform float k, life; uniform vec3 color;
      void main() { float d = length(gl_FragCoord.xy - res * .5 - at) / k;
        vec3 c = vec3(.008, .012, .03) + vec3(.012, .03, .1) * exp(-d * d * .35);
        c += color * ((.05 + .06 * life) * exp(-(d - 1.2) * (d - 1.2) * 9.) + .03 * exp(-d * d * .5));
        c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.99, 78.23))) * 43758.5) - .5) / 255.;  // hides colour bands
        gl_FragColor = vec4(c, 1.); }`],
  };
  let gl, programs, buffers;
  function start() {
    gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false, powerPreference: "low-power" });
    if (!gl) { canvas.style.background = "radial-gradient(circle, #0d2c63, #03050c 65%)"; return; }
    programs = {}; buffers = {};
    for (const [name, sources] of Object.entries(SHADERS)) {
      const program = gl.createProgram();
      sources.forEach((source, i) => {
        const shader = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER);
        gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`${name}: ${gl.getShaderInfoLog(shader)}`);
      });
      gl.linkProgram(program); programs[name] = { program, where: {} };
    }
    const fill = (name, data) => { buffers[name] = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buffers[name]); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW); };
    fill("points", points); fill("lines", lines); fill("ring", ring); fill("back", [-1, -1, 3, -1, -1, 3]); fill("live", []);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
  function use(name, buffer, layout, uniforms) {
    const { program, where } = programs[name];
    gl.useProgram(program); gl.bindBuffer(gl.ARRAY_BUFFER, buffers[buffer]);
    const stride = layout.reduce((s, [, n]) => s + n, 0) * 4; let offset = 0;
    for (let i = 0; i < 6; i++) gl.disableVertexAttribArray(i);
    for (const [attribute, n] of layout) {
      const a = gl.getAttribLocation(program, attribute);
      gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, n, gl.FLOAT, false, stride, offset); offset += n * 4;
    }
    for (const [key, v] of Object.entries(uniforms)) {
      const u = key in where ? where[key] : (where[key] = gl.getUniformLocation(program, key));
      if (u === null) continue;
      if (v.length === 9) gl.uniformMatrix3fv(u, false, v); else if (v.length === 7) gl.uniform1fv(u, v); else if (v.length) gl[`uniform${v.length}fv`](u, v); else gl.uniform1f(u, v);
    }
  }

  let state = "idle", color = STATES.idle.color.slice(), life = 0, sweep = 0, spin = 0, yaw = 0, tilt = 0, push = 0, kick = 0, open = 0, wave = 9, level = 0, loud = 0, clock = 1, last = 0;
  let pulses = [], w = 1, h = 1, dpr = 1, drag = null;
  function fire(i, hops) {
    if (pulses.length < 260) pulses.push({ from: i, to: near[i][Math.floor(Math.random() * near[i].length)], t: 0, hops });
  }
  const lit = LOBES.map(() => 0);
  const anyone = () => Math.floor(Math.random() * CELLS);

  function draw(dt) {
    const goal = STATES[state], ease = calm ? 1 : Math.min(1, dt * 3);
    for (let i = 0; i < 3; i++) color[i] = mix(color[i], goal.color[i], ease);
    life = mix(life, goal.life, ease); sweep = mix(sweep, goal.sweep, ease);
    open = mix(open, goal.open, calm ? 1 : Math.min(1, dt * (goal.open ? 1.9 : 0.9)));
    LOBES.forEach((_, i) => { lit[i] = mix(lit[i], goal.lit.includes(i) ? 1 : 0, calm ? 1 : Math.min(1, dt * 4)); });
    level = mix(level, loud, Math.min(1, dt * 14)); wave += dt * 1.5;
    spin += dt * goal.spin; clock += dt * (1 + life * 0.5); push *= Math.exp(-dt * 1.5); kick *= Math.exp(-dt * 1.8);
    if (!drag) {
      // Clenched, it turns all the way round. Unfolded, it sways about the side view, where a brain is easiest to recognise.
      const side = Math.round(yaw / Math.PI) * Math.PI + 0.55 * Math.sin(clock * 0.45);
      yaw += dt * (push + 0.13 * (1 - open)) + (side - yaw) * open * Math.min(1, dt * 1.6);
    }

    const live = [], found = []; // signals and glowing cells, sent fresh each frame
    pulses = pulses.filter((p) => {
      p.t += dt * 3.2;
      const a = spot(cells[p.from].p), b = spot(cells[p.to].p), t = Math.min(1, p.t);
      live.push(...a.map((v, i) => (i === 6 ? v : mix(v, b[i], t))), 0.55, 0.95, 1, 1, 2.4, 0);
      if (p.t < 1) return true;
      cells[p.to].heat = Math.max(cells[p.to].heat, 0.55);
      if (p.hops > 0) fire(p.to, p.hops - 1);
      return false;
    });
    for (const c of cells) {
      c.heat = Math.max(c.lock, c.heat - dt * 1.3);
      if (c.lock) found.push(...spot(c.p), 0.75, 0.92, 1, 1, 64, 1, ...spot(c.p), 1, 1, 1, 1, 10, 0); // the only white cells
      else if (c.heat > 0.02) live.push(...spot(c.p), 0.2, 0.75, 1, 0.5 * c.heat, 16, 1);
    }
    live.push(...found); // last, so nothing covers them
    if (!gl || gl.isContextLost()) return;

    // Floats around its half of the window, nearer and further, tilting as it goes.
    const half = Math.min(w, h * 0.92) * 0.5, f = clock;
    const k = half * 0.62 * (1 + 0.09 * Math.sin(f * 0.23) + 0.04 * Math.sin(f * 0.51) - 0.16 * kick * Math.cos(kick * 7)) * dpr, room = Math.max(0, w * 0.5 - half * 0.8);
    const at = [(Math.sin(f * 0.31) * 0.7 + Math.sin(f * 0.17 + 2) * 0.3) * (half * (0.1 + 0.08 * life) + room * 0.45) * dpr,
                (h * 0.035 + (Math.sin(f * 0.41 + 1) * 0.65 + Math.sin(f * 0.23) * 0.35) * half * (0.1 + 0.07 * life)) * dpr];
    const x = tilt + 0.2 * Math.sin(f * 0.29), z = 0.14 * Math.sin(f * 0.21 + 1);
    const [cy, sy, cx, sx, cz, sz] = [Math.cos(yaw), Math.sin(yaw), Math.cos(x), Math.sin(x), Math.cos(z), Math.sin(z)];
    const turn = [cz * cy + sz * sx * sy, sz * cx, -cz * sy + sz * sx * cy, -sz * cy + cz * sx * sy, cz * cx, sz * sy + cz * sx * cy, cx * sy, -sx, cx * cy];
    const all = { t: clock, life, k, at, turn, res: [canvas.width, canvas.height], unit: Math.max(1, k / 210), color, spin, sweep, open, level, wave, lit };
    const SPOT = [["p", 3], ["b", 3], ["info", 2], ["c", 4]], POINT = [...SPOT, ["size", 2]];
    gl.viewport(0, 0, canvas.width, canvas.height);
    use("back", "back", [["p", 2]], all); gl.drawArrays(gl.TRIANGLES, 0, 3);
    use("lines", "lines", SPOT, all); gl.drawArrays(gl.LINES, 0, lines.length / 12);
    use("points", "points", POINT, all); gl.drawArrays(gl.POINTS, 0, points.length / 14);
    use("ring", "ring", [["r", 4]], all); gl.drawArrays(gl.POINTS, 0, ring.length / 4);
    if (live.length) {
      use("points", "live", POINT, all);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(live), gl.DYNAMIC_DRAW); gl.drawArrays(gl.POINTS, 0, live.length / 14);
    }
  }
  function resize() {
    const r = canvas.getBoundingClientRect(); dpr = Math.min(devicePixelRatio || 1, 1.5);
    w = Math.max(1, r.width); h = Math.max(1, r.height);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); draw(0);
  }
  function frame(now) {
    // 30 frames a second: smooth enough, and leaves power for the model.
    if (!calm && now - last >= 32) {
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      for (let n = STATES[state].rate * dt; Math.random() < n; n--) fire(anyone(), 6);
      draw(dt);
    }
    requestAnimationFrame(frame);
  }

  // Drag to turn it. It keeps some of the spin when let go.
  canvas.style.touchAction = "none"; canvas.style.cursor = "grab";
  canvas.onpointerdown = (e) => { drag = [e.clientX, e.clientY, e.timeStamp]; push = 0; canvas.setPointerCapture(e.pointerId); canvas.style.cursor = "grabbing"; };
  canvas.onpointermove = (e) => {
    if (!drag) return;
    const dx = e.clientX - drag[0], ms = Math.max(8, e.timeStamp - drag[2]);
    yaw += dx * 0.008; tilt = Math.max(-1.2, Math.min(1.2, tilt + (e.clientY - drag[1]) * 0.006));
    push = Math.max(-4, Math.min(4, dx * 8 / ms)); drag = [e.clientX, e.clientY, e.timeStamp];
    if (calm) draw(0);
  };
  canvas.onpointerup = canvas.onpointercancel = () => { drag = null; canvas.style.cursor = "grab"; };
  canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
  canvas.addEventListener("webglcontextrestored", () => { start(); draw(0); });
  start(); new ResizeObserver(resize).observe(canvas); requestAnimationFrame(frame);

  const cellFor = (id) => (id * 2654435761 % 4294967296) % CELLS;
  return {
    set(next) {
      const was = state; state = STATES[next] ? next : "idle";
      if (calm) return draw(0);
      if (was !== state && state !== "idle") { // reacts to each new step, most of all to a new question
        wave = 0; kick = was === "idle" || was === "error" ? 1 : 0.5; push = Math.max(push, 1.6 * kick);
        for (let n = 0; n < 40 * kick; n++) fire(anyone(), 5);
      }
    },
    recall(ids) { for (const id of ids) { const i = cellFor(id); cells[i].lock = cells[i].heat = 1; if (!calm) for (let n = 0; n < 5; n++) fire(i, 9); } if (calm) draw(0); },
    release() { for (const c of cells) { c.lock = 0; if (calm) c.heat = 0; } if (calm) draw(0); },
    sound(loudness) { loud = calm ? 0 : Math.max(0, Math.min(1, loudness)); }, // 0 to 1, from a voice
    spark() { if (!calm) fire(anyone(), 3); },
  };
})();
