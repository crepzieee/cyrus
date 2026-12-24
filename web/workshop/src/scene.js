import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { Brush, Evaluator, SUBTRACTION } from 'three-bvh-csg';
import { buildGeometry } from './parts.js';

const COLORS = { solid: 0x2fd4ff, alt: 0x3f86ff, cut: 0xff6a5e, pick: 0xffc46b, hover: 0xa6f3ff };
const rad = THREE.MathUtils.degToRad;

const VERT = `varying vec3 vN; varying vec3 vP; varying vec3 vV;
void main(){ vec4 w = modelMatrix*vec4(position,1.); vP=w.xyz; vN=normalize(mat3(modelMatrix)*normal); vV=normalize(cameraPosition-w.xyz); gl_Position=projectionMatrix*viewMatrix*w; }`;
const FRAG = `uniform vec3 color; uniform float time, reveal, solid, boost; varying vec3 vN; varying vec3 vP; varying vec3 vV;
void main(){
  if (vP.y > reveal) discard;
  vec3 n = normalize(vN); if (!gl_FrontFacing) n=-n;
  float rim = pow(1.-abs(dot(n,normalize(vV))),1.7);
  float edge = smoothstep(5.,0.,reveal-vP.y);
  if (solid > .5) {
    float l = .28+.62*max(0.,dot(n,normalize(vec3(.45,.8,.5))))+.12*max(0.,dot(n,normalize(vec3(-.7,.1,-.4))));
    gl_FragColor=vec4(color*l*(.8+boost*.3)+vec3(.55,.85,1.)*rim*.28+edge*vec3(.8,1.,1.),1.); return;
  }
  float lines = .72+.28*sin(vP.y*3.4-time*2.2);
  float sweep = smoothstep(9.,0.,abs(mod(time*26.,420.)-40.-vP.y))*.35;
  float a = (.045+rim*.5)*lines*(1.+boost)+sweep*.5+edge*.8;
  gl_FragColor=vec4(mix(color,vec3(1.),rim*.25+edge*.5)*a,1.);
}`;
const LINE_VERT = `varying float y; uniform float size; void main(){ vec4 w=modelMatrix*vec4(position,1.); y=w.y; gl_Position=projectionMatrix*viewMatrix*w; gl_PointSize=size; }`;
const LINE_FRAG = `uniform vec3 color; uniform float reveal, alpha; varying float y; void main(){ if(y>reveal) discard; gl_FragColor=vec4(color*alpha,1.); }`;

// Cutting splits flat faces into slivers whose edges don't line up, and the normal edge finder draws all of them.
// This keeps an edge only if no flat neighbour runs along it.
function cutEdges(geo) {
  const e = new THREE.EdgesGeometry(geo, 28).attributes.position, p = geo.attributes.position, ix = geo.index;
  const n = (ix ? ix.count : p.count) / 3, tris = [], keep = [], a = new THREE.Vector3(), b = new THREE.Vector3(), m = new THREE.Vector3(), q = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const v = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(p, ix ? ix.getX(i * 3 + k) : i * 3 + k)), t = new THREE.Triangle(...v);
    if (t.getArea() > 1e-7) tris.push({ t, n: t.getNormal(new THREE.Vector3()), box: new THREE.Box3().setFromPoints(v).expandByScalar(1e-3) });
  }
  for (let i = 0; i < e.count; i += 2) {
    a.fromBufferAttribute(e, i); b.fromBufferAttribute(e, i + 1); m.lerpVectors(a, b, 0.5);
    const on = tris.filter(({ t, box }) => box.containsPoint(m) && t.closestPointToPoint(m, q).distanceTo(m) < 1e-3);
    if (on.length < 2 || on.some((x) => x.n.dot(on[0].n) < 0.88)) keep.push(a.x, a.y, a.z, b.x, b.y, b.z);
  }
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(keep, 3));
}

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    this.r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
    this.r.setPixelRatio(Math.min(devicePixelRatio || 1, 1.25));
    this.scene = new THREE.Scene();
    this.cam = new THREE.PerspectiveCamera(38, 1, 1, 6000);
    this.cam.position.set(190, 170, 260);
    this.orbit = new OrbitControls(this.cam, canvas);
    Object.assign(this.orbit, { enableDamping: true, dampingFactor: 0.08, minDistance: 30, maxDistance: 2500, maxPolarAngle: Math.PI * 0.54 });
    this.orbit.target.set(0, 30, 0);
    this.gizmo = new TransformControls(this.cam, canvas);
    this.gizmo.setSize(0.75); this.gizmo.setTranslationSnap(1); this.gizmo.setRotationSnap(rad(15));
    this.scene.add(this.gizmo.getHelper());
    this.gizmo.addEventListener('dragging-changed', (e) => { this.orbit.enabled = !e.value; });
    this.root = new THREE.Group(); this.scene.add(this.root);
    this.nodes = new Map(); this.evaluator = new Evaluator();
    this.evaluator.attributes = ['position', 'normal']; this.evaluator.useGroups = false;
    this.time = 0; this.spinTime = 0; this.motion = false; this.explode = 0; this.explodeTo = 0; this.solid = false;
    this.selected = null; this.hovered = null; this.ray = new THREE.Raycaster();
    this.#floor(); this.#measure();
  }

  #add(mat) { return Object.assign(mat, { transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }); }

  #floor() {
    const g = new THREE.Group(); this.floor = g; this.scene.add(g);
    const line = (pts, color, opacity) => {
      const o = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)),
        this.#add(new THREE.LineBasicMaterial({ color, opacity })));
      g.add(o); return o;
    };
    const arc = (r, from, to, out, y = 0) => {
      const n = Math.max(2, Math.round(((to - from) * r) / 7));
      for (let i = 0; i < n; i++) for (const k of [i, i + 1]) { const a = from + ((to - from) * k) / n; out.push(r * Math.cos(a), y, r * Math.sin(a)); }
    };
    const grid = [];
    for (let i = -14; i <= 14; i++) { const s = Math.sqrt(150 ** 2 - (i * 10) ** 2); grid.push(i * 10, 0, -s, i * 10, 0, s, -s, 0, i * 10, s, 0, i * 10); }
    line(grid, 0x1b5f8f, 0.28);
    const rings = []; for (const r of [150, 153, 196]) arc(r, 0, Math.PI * 2, rings); line(rings, 0x2fc4ff, 0.5);
    const ticks = [];
    for (let i = 0; i < 180; i++) { const a = (i * Math.PI) / 90, o = i % 15 === 0 ? 170 : i % 5 === 0 ? 163 : 158; ticks.push(154 * Math.cos(a), 0, 154 * Math.sin(a), o * Math.cos(a), 0, o * Math.sin(a)); }
    line(ticks, 0x2fc4ff, 0.42);
    const sweep = (r, parts, color, op) => { const p = []; for (const [a, b] of parts) for (const w of [0, 1.2, 2.4]) arc(r + w, a, b, p); return line(p, color, op); };
    this.arcs = [sweep(180, [[0, 1.1], [2.2, 2.9], [4, 5.2]], 0x59e1ff, 0.75), sweep(188, [[0.4, 0.9], [3, 4.4]], 0x3f86ff, 0.9), sweep(204, [[1.4, 1.7], [2.6, 3.4], [5.2, 5.5]], 0x59e1ff, 0.4)];
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const x = c.getContext('2d'), gr = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(60,170,255,.5)'); gr.addColorStop(0.5, 'rgba(30,100,220,.16)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 128, 128);
    this.glow = new THREE.Mesh(new THREE.PlaneGeometry(480, 480).rotateX(-Math.PI / 2), this.#add(new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c) })));
    this.glow.position.y = -0.5; g.add(this.glow);
    const dust = []; for (let i = 0; i < 160; i++) { const a = Math.random() * 6.283, r = 30 + Math.random() * 190; dust.push(r * Math.cos(a), Math.random() * 190, r * Math.sin(a)); }
    this.dust = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(dust, 3)),
      this.#add(new THREE.PointsMaterial({ color: 0x58cfff, size: 1.6, sizeAttenuation: false, opacity: 0.5 })));
    g.add(this.dust);
  }

  #measure() {
    const m = () => new THREE.LineBasicMaterial({ color: COLORS.pick, depthTest: false, transparent: true });
    const seg = (n) => new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3)), m());
    this.tape = seg(1); this.box = seg(9); this.box.material.color.set(COLORS.hover); this.box.material.opacity = 0.65;
    this.pins = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3)), new THREE.PointsMaterial({ color: COLORS.pick, size: 9, sizeAttenuation: false, depthTest: false }));
    for (const o of [this.tape, this.box, this.pins]) { o.visible = false; o.frustumCulled = false; o.renderOrder = 9; this.scene.add(o); }
  }

  // Makes the 3D objects match the list of parts. Only changed parts are rebuilt.
  sync(parts, { reveal = false } = {}) {
    const ids = new Set(parts.map((p) => p.id));
    for (const [id, n] of this.nodes) if (!ids.has(id)) this.#drop(id, n);
    parts.forEach((p, i) => {
      let n = this.nodes.get(p.id);
      const key = JSON.stringify([p.type, p.dims]);
      if (!n) {
        n = { group: new THREE.Group(), rotor: new THREE.Group(), offset: new THREE.Vector3(), reveal: reveal ? -5 : 1e5 };
        const u = () => ({ color: { value: new THREE.Color() }, time: { value: 0 }, reveal: { value: 1e5 }, solid: { value: 0 }, boost: { value: 0 }, alpha: { value: 0.8 }, size: { value: 2.4 } });
        n.mat = this.#add(new THREE.ShaderMaterial({ uniforms: u(), vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide }));
        n.lineMat = this.#add(new THREE.ShaderMaterial({ uniforms: u(), vertexShader: LINE_VERT, fragmentShader: LINE_FRAG }));
        n.dotMat = this.#add(new THREE.ShaderMaterial({ uniforms: u(), vertexShader: LINE_VERT, fragmentShader: LINE_FRAG }));
        n.mesh = new THREE.Mesh(new THREE.BufferGeometry(), n.mat); n.mesh.userData.id = p.id;
        n.lines = new THREE.LineSegments(new THREE.BufferGeometry(), n.lineMat);
        n.dots = new THREE.Points(new THREE.BufferGeometry(), n.dotMat);
        n.rotor.add(n.mesh, n.lines, n.dots); n.group.add(n.rotor); this.root.add(n.group); this.nodes.set(p.id, n);
      }
      if (n.key !== key) { n.base?.dispose(); n.base = buildGeometry(p.type, p.dims); n.key = key; n.cutKey = null; }
      n.part = p; n.index = i;
      n.group.position.fromArray(p.pos); n.group.rotation.set(...p.rot.map(rad));
      n.group.updateMatrix();
    });
    this.#cut(parts); this.#offsets(); this.paint(); this.placeAll();
  }

  #drop(id, n) {
    if (this.gizmo.object === n.group) this.gizmo.detach();
    this.root.remove(n.group); this.nodes.delete(id);
    for (const g of new Set([n.base, n.mesh.geometry, n.lines.geometry, n.dots.geometry])) g?.dispose();
    for (const m of [n.mat, n.lineMat, n.dotMat]) m.dispose();
  }

  // Subtracts every "cut" part from the solid parts it touches.
  #cut(parts) {
    const cutters = parts.filter((p) => p.mode === 'cut').map((p) => this.nodes.get(p.id));
    const bounds = (n) => n.base.boundingBox.clone().applyMatrix4(n.group.matrix);
    for (const p of parts) {
      const n = this.nodes.get(p.id);
      const mine = p.mode === 'cut' ? [] : cutters.filter((c) => bounds(c).intersectsBox(bounds(n)));
      const key = n.key + (mine.length ? JSON.stringify([p.pos, p.rot, mine.map((c) => [c.key, c.part.pos, c.part.rot])]) : '');
      if (n.cutKey === key) continue;
      n.cutKey = key;
      let geo = n.base;
      if (mine.length) {
        const inv = n.group.matrix.clone().invert();
        for (const c of mine) {
          const a = new Brush(geo), b = new Brush(c.base);
          a.updateMatrixWorld(); b.applyMatrix4(inv.clone().multiply(c.group.matrix)); b.updateMatrixWorld();
          const out = this.evaluator.evaluate(a, b, SUBTRACTION).geometry;
          if (geo !== n.base) geo.dispose();
          geo = out;
        }
      }
      if (n.mesh.geometry !== n.base) n.mesh.geometry.dispose();
      n.lines.geometry.dispose(); n.dots.geometry.dispose();
      n.mesh.geometry = geo; geo.computeBoundingBox(); geo.computeBoundingSphere();
      n.lines.geometry = mine.length ? cutEdges(geo) : new THREE.EdgesGeometry(geo, 28);
      n.dots.geometry = n.lines.geometry.clone();
    }
  }

  // Where each part goes when the design is pulled apart.
  #offsets() {
    const all = [...this.nodes.values()]; if (!all.length) return;
    const box = new THREE.Box3(); all.forEach((n) => box.expandByPoint(n.group.position.clone().fromArray(n.part.pos)));
    const mid = box.getCenter(new THREE.Vector3());
    const same = new Map();
    for (const n of all) {
      if (n.part.explode) { n.offset.fromArray(n.part.explode); continue; }
      const pos = new THREE.Vector3().fromArray(n.part.pos);
      n.offset.copy(pos).sub(mid).multiplyScalar(1.3);
      // Parts that share a centre would stay stuck inside each other, so stack them upwards instead.
      const k = pos.toArray().map(Math.round).join(), i = same.get(k) || 0; same.set(k, i + 1);
      const s = n.base.boundingBox.getSize(new THREE.Vector3());
      n.offset.y += i * (Math.min(s.x, s.y, s.z) + 18);
      if (n.offset.y < 0) n.offset.y = Math.max(n.offset.y, -n.part.pos[1] * 0.5);
    }
  }

  placeAll() {
    for (const n of this.nodes.values()) if (!n.held) n.group.position.fromArray(n.part.pos).addScaledVector(n.offset, this.explode);
  }
  // The position to store for a part that was just moved on screen, with the pull-apart offset taken off.
  restPosition(id) {
    const n = this.nodes.get(id);
    return n.group.position.clone().addScaledVector(n.offset, -this.explode).toArray().map((v) => Math.round(v * 10) / 10);
  }

  paint() {
    for (const [id, n] of this.nodes) {
      const cut = n.part.mode === 'cut', picked = id === this.selected, hov = id === this.hovered;
      const c = picked ? COLORS.pick : cut ? COLORS.cut : n.index % 3 === 2 ? (this.solid ? 0x7fa6ff : COLORS.alt) : COLORS.solid;
      for (const m of [n.mat, n.lineMat, n.dotMat]) m.uniforms.color.value.set(c);
      n.lineMat.uniforms.alpha.value = this.solid && !cut ? 0.35 : picked ? 1 : hov ? 1 : cut ? 0.75 : 0.62;
      n.dotMat.uniforms.alpha.value = picked ? 1 : 0.85; n.dots.visible = !this.solid;
      n.mat.uniforms.boost.value = picked ? 0.9 : hov ? 0.8 : 0;
      const s = this.solid && !cut; n.mat.uniforms.solid.value = s ? 1 : 0;
      n.mat.blending = s ? THREE.NoBlending : THREE.AdditiveBlending; n.mat.depthWrite = s; n.mat.transparent = !s;
      n.mesh.renderOrder = s ? 0 : 1;
    }
  }

  select(id) {
    this.selected = id; this.paint();
    const n = this.nodes.get(id);
    if (n && this.gizmoOn !== false) this.gizmo.attach(n.group); else this.gizmo.detach();
  }

  hit(x, y) {
    this.ray.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), this.cam);
    const h = this.ray.intersectObjects([...this.nodes.values()].map((n) => n.mesh), false)[0];
    return h ? { id: h.object.userData.id, point: h.point, face: h.face, object: h.object } : null;
  }
  // Snaps to a corner when the click lands near one.
  snapPoint(h) {
    const p = h.object.geometry.attributes.position, v = new THREE.Vector3(), reach = this.cam.position.distanceTo(h.point) * 0.018;
    let best = h.point.clone(), d = reach;
    for (const i of [h.face.a, h.face.b, h.face.c]) { v.fromBufferAttribute(p, i).applyMatrix4(h.object.matrixWorld); const e = v.distanceTo(h.point); if (e < d) { d = e; best = v.clone(); } }
    return best;
  }

  grab(id, x, y, mode) {
    const n = this.nodes.get(id), q = new THREE.Vector3();
    this.ray.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), this.cam);
    const normal = mode === 'bench' ? new THREE.Vector3(0, 1, 0) : this.cam.getWorldDirection(new THREE.Vector3()).negate();
    if (mode === 'lift') { normal.y = 0; normal.normalize(); }
    const h = this.hit(x, y), at = h && h.id === id ? h.point : n.group.position;
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, at);
    if (!this.ray.ray.intersectPlane(plane, q)) return null;
    n.held = true;
    return { id, plane, mode, delta: n.group.position.clone().sub(q), from: n.group.position.clone() };
  }
  dragTo(g, x, y) {
    const n = this.nodes.get(g.id), q = new THREE.Vector3(); if (!n) return;
    this.ray.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), this.cam);
    if (!this.ray.ray.intersectPlane(g.plane, q) || q.distanceTo(this.cam.position) > 3000) return;
    q.add(g.delta); if (g.mode === 'lift') { q.x = g.from.x; q.z = g.from.z; }
    n.group.position.set(Math.round(q.x), g.mode === 'bench' ? g.from.y : Math.round(q.y), Math.round(q.z));
  }
  release(id) { const n = this.nodes.get(id); if (n) n.held = false; }

  bounds(id, atRest = false) {
    const b = new THREE.Box3(), t = new THREE.Box3();
    for (const [k, n] of this.nodes) {
      if (id ? k !== id : n.part.mode === 'cut') continue;
      const m = new THREE.Matrix4().makeRotationFromEuler(n.group.rotation).setPosition(atRest ? new THREE.Vector3().fromArray(n.part.pos) : n.group.position);
      // Exact corners rather than the box of a rotated box, so the sizes shown are true.
      const p = n.mesh.geometry.attributes.position, v = new THREE.Vector3(); t.makeEmpty();
      for (let i = 0; i < p.count; i++) t.expandByPoint(v.fromBufferAttribute(p, i).applyMatrix4(m));
      if (!t.isEmpty()) b.union(t);
    }
    return b;
  }

  // Dimension lines around the selected part. Returns label anchors.
  dimension(id) {
    if (!id || !this.nodes.has(id)) { this.box.visible = false; return []; }
    const b = this.bounds(id), g = 7, a = this.box.geometry.attributes.position, { min: m, max: x } = b;
    const L = [[[m.x, m.y, x.z + g], [x.x, m.y, x.z + g]], [[x.x + g, m.y, x.z], [x.x + g, x.y, x.z]], [[x.x + g, m.y, m.z], [x.x + g, m.y, x.z]]];
    const t = 2.5, seg = [...L,
      [[m.x, m.y, x.z + g - t], [m.x, m.y, x.z + g + t]], [[x.x, m.y, x.z + g - t], [x.x, m.y, x.z + g + t]],
      [[x.x + g - t, m.y, x.z], [x.x + g + t, m.y, x.z]], [[x.x + g - t, x.y, x.z], [x.x + g + t, x.y, x.z]],
      [[x.x + g - t, m.y, m.z], [x.x + g + t, m.y, m.z]], [[x.x + g - t, m.y, x.z], [x.x + g + t, m.y, x.z]]];
    seg.flat().forEach((p, i) => a.setXYZ(i, ...p)); a.needsUpdate = true; this.box.visible = true;
    return L.map(([p, q]) => ({ at: new THREE.Vector3().fromArray(p).add(new THREE.Vector3().fromArray(q)).multiplyScalar(0.5), mm: new THREE.Vector3().fromArray(p).distanceTo(new THREE.Vector3().fromArray(q)) }));
  }
  setTape(a, b) {
    this.pins.visible = !!a; this.tape.visible = !!b; if (!a) return;
    const p = this.pins.geometry.attributes.position, q = b || a;
    p.setXYZ(0, a.x, a.y, a.z); p.setXYZ(1, q.x, q.y, q.z); p.needsUpdate = true;
    const l = this.tape.geometry.attributes.position; l.setXYZ(0, a.x, a.y, a.z); l.setXYZ(1, q.x, q.y, q.z); l.needsUpdate = true;
  }
  project(v) { const p = v.clone().project(this.cam); return { x: ((p.x + 1) / 2) * this.w, y: ((1 - p.y) / 2) * this.h, ok: p.z < 1 }; }

  fit(instant) {
    const saved = this.explode; this.explode = this.explodeTo; this.placeAll();
    const b = this.bounds(); this.explode = saved; this.placeAll();
    if (b.isEmpty()) b.set(new THREE.Vector3(-70, 0, -70), new THREE.Vector3(70, 70, 70));
    const s = b.getBoundingSphere(new THREE.Sphere()), dir = this.cam.position.clone().sub(this.orbit.target).normalize();
    const half = Math.atan(Math.tan(rad(this.cam.fov / 2)) * Math.min(1, this.cam.aspect * (this.usable || 1)));
    this.fly = { t: 0, a: this.cam.position.clone(), b: s.center.clone().addScaledVector(dir, Math.max(90, (s.radius * 1.3) / Math.sin(half))), c: this.orbit.target.clone(), d: s.center.clone() };
    if (instant) this.fly.t = 1;
  }
  resize(w, h, shift = 0) { this.w = w; this.h = h; this.r.setSize(w, h, false); this.cam.aspect = w / h; this.cam.setViewOffset(w, h, shift, h * 0.06, w, h); this.cam.updateProjectionMatrix(); }

  tick(dt) {
    this.time += dt; if (this.motion) this.spinTime += dt;
    const was = this.explode; this.explode += (this.explodeTo - this.explode) * Math.min(1, dt * 5);
    if (Math.abs(this.explodeTo - this.explode) < 0.002) this.explode = this.explodeTo;
    if (was !== this.explode && !this.gizmo.dragging) this.placeAll();
    this.arcs.forEach((a, i) => { a.rotation.y = this.time * [0.12, -0.2, 0.07][i]; });
    this.dust.rotation.y = this.time * 0.02;
    for (const n of this.nodes.values()) {
      n.rotor.rotation.y = this.motion || this.spinTime ? ((n.part.spin || 0) * Math.PI * 2 * this.spinTime) / 60 : 0;
      if (n.reveal < 1e5) { n.reveal += dt * 150; if (n.reveal > 700) n.reveal = 1e5; }
      for (const m of [n.mat, n.lineMat, n.dotMat]) { m.uniforms.reveal.value = n.reveal; m.uniforms.time.value = this.time; }
    }
    if (this.fly) {
      const f = this.fly; f.t = Math.min(1, f.t + dt / 0.7); const e = 1 - (1 - f.t) ** 3;
      this.cam.position.lerpVectors(f.a, f.b, e); this.orbit.target.lerpVectors(f.c, f.d, e); if (f.t >= 1) this.fly = null;
    }
    this.orbit.update(); this.r.render(this.scene, this.cam);
  }
}
