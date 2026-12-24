import * as THREE from 'three';

// Every size is in millimetres. Each part is centred on its own origin, and its axis is Y (up).
export const TYPES = {
  box:      { label: 'Box',      dims: { w: 40, h: 20, d: 30 } },
  cylinder: { label: 'Cylinder', dims: { dia: 30, h: 30 } },
  tube:     { label: 'Tube',     dims: { dia: 40, bore: 30, h: 30 } },
  sphere:   { label: 'Sphere',   dims: { dia: 36 } },
  cone:     { label: 'Cone',     dims: { dia: 36, top: 0, h: 40 } },
  ring:     { label: 'Ring',     dims: { dia: 50, thick: 6 } },
  gear:     { label: 'Gear',     dims: { teeth: 20, module: 2, h: 8, bore: 6 } },
  plate:    { label: 'Plate',    dims: { w: 70, d: 50, h: 4, hole: 5 } },
  hex:      { label: 'Hex',      dims: { across: 20, bore: 0, h: 10 } },
};

export const DIM_LABELS = {
  w: 'Width', h: 'Height', d: 'Depth', dia: 'Diameter', bore: 'Hole', top: 'Top diameter',
  thick: 'Thickness', teeth: 'Teeth', module: 'Tooth size', hole: 'Corner holes', across: 'Across flats',
};

const ZERO_OK = new Set(['bore', 'top', 'hole']);

export function cleanDims(type, given = {}) {
  const out = {};
  for (const [k, def] of Object.entries(TYPES[type].dims)) {
    let v = Number(given[k]);
    if (!Number.isFinite(v)) v = def;
    v = Math.min(1000, Math.max(ZERO_OK.has(k) ? 0 : 0.2, v));
    if (k === 'teeth') v = Math.round(Math.min(120, Math.max(8, v)));
    if (k === 'module') v = Math.min(20, Math.max(0.5, v));
    out[k] = Math.round(v * 100) / 100;
  }
  // A hole can't be wider than the material around it.
  if (type === 'tube') out.bore = Math.min(Math.max(out.bore, 0.2), out.dia - 0.4);
  if (type === 'hex') out.bore = Math.min(out.bore, out.across - 0.8);
  if (type === 'ring') out.thick = Math.min(out.thick, out.dia / 2 - 0.1);
  if (type === 'gear') out.bore = Math.min(out.bore, Math.max(0, out.module * (out.teeth - 2.5) - 1));
  if (type === 'plate') out.hole = Math.min(out.hole, Math.min(out.w, out.d) / 3);
  return out;
}

function extrude(shape, h, curveSegments = 40) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false, curveSegments });
  g.translate(0, 0, -h / 2);
  g.rotateX(-Math.PI / 2);
  return g;
}

function circleHole(x, y, r) {
  const p = new THREE.Path();
  p.absarc(x, y, r, 0, Math.PI * 2, true);
  return p;
}

// True involute teeth at a 20 degree pressure angle, so two gears with the same tooth size mesh.
export function gearShape(z, m, backlash = 0.12) {
  const pa = (20 * Math.PI) / 180;
  const rp = (m * z) / 2, rb = rp * Math.cos(pa), ro = rp + m, rr = rp - 1.25 * m;
  const inv = (a) => Math.tan(a) - a;
  const half = Math.PI / (2 * z) - backlash / (2 * rp);
  const flank = (r) => half + inv(pa) - inv(Math.acos(Math.min(1, rb / r)));
  const pts = [];
  const start = Math.max(rb, rr);
  for (let i = 0; i < z; i++) {
    const c = (i * 2 * Math.PI) / z;
    const at = (r, a) => pts.push(new THREE.Vector2(r * Math.cos(c + a), r * Math.sin(c + a)));
    if (rr < rb) at(rr, -flank(rb));
    for (let k = 0; k <= 5; k++) { const r = start + ((ro - start) * k) / 5; at(r, -flank(r)); }
    for (let k = 5; k >= 0; k--) { const r = start + ((ro - start) * k) / 5; at(r, flank(r)); }
    if (rr < rb) at(rr, flank(rb));
  }
  return new THREE.Shape(pts);
}

export function buildGeometry(type, d) {
  let g;
  switch (type) {
    case 'box': g = new THREE.BoxGeometry(d.w, d.h, d.d); break;
    case 'cylinder': g = new THREE.CylinderGeometry(d.dia / 2, d.dia / 2, d.h, 48); break;
    case 'sphere': g = new THREE.SphereGeometry(d.dia / 2, 36, 24); break;
    case 'cone': g = new THREE.CylinderGeometry(d.top / 2, d.dia / 2, d.h, 48); break;
    case 'ring': g = new THREE.TorusGeometry(d.dia / 2 - d.thick / 2, d.thick / 2, 16, 64); g.rotateX(Math.PI / 2); break;
    case 'tube': {
      const s = new THREE.Shape(); s.absarc(0, 0, d.dia / 2, 0, Math.PI * 2, false);
      s.holes.push(circleHole(0, 0, d.bore / 2)); g = extrude(s, d.h); break;
    }
    case 'gear': {
      const s = gearShape(d.teeth, d.module);
      if (d.bore > 0) s.holes.push(circleHole(0, 0, d.bore / 2));
      g = extrude(s, d.h, 24); break;
    }
    case 'plate': {
      const s = new THREE.Shape([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => new THREE.Vector2((x * d.w) / 2, (y * d.d) / 2)));
      if (d.hole > 0) for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]])
        s.holes.push(circleHole(x * (d.w / 2 - d.hole), y * (d.d / 2 - d.hole), d.hole / 2));
      g = extrude(s, d.h, 20); break;
    }
    case 'hex': {
      const r = d.across / Math.sqrt(3);
      const s = new THREE.Shape(Array.from({ length: 6 }, (_, i) => new THREE.Vector2(r * Math.cos((i * Math.PI) / 3), r * Math.sin((i * Math.PI) / 3))));
      if (d.bore > 0) s.holes.push(circleHole(0, 0, d.bore / 2));
      g = extrude(s, d.h, 24); break;
    }
    default: throw new Error(`Unknown part type: ${type}`);
  }
  g.computeVertexNormals();
  g.computeBoundingBox();
  return g;
}

export function partHeight(p) {
  return p.type === 'sphere' ? p.dims.dia : p.type === 'ring' ? p.dims.thick : p.dims.h;
}

export function volume(geometry) {
  const p = geometry.attributes.position, ix = geometry.index;
  const n = ix ? ix.count : p.count;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let v = 0;
  for (let i = 0; i < n; i += 3) {
    a.fromBufferAttribute(p, ix ? ix.getX(i) : i);
    b.fromBufferAttribute(p, ix ? ix.getX(i + 1) : i + 1);
    c.fromBufferAttribute(p, ix ? ix.getX(i + 2) : i + 2);
    v += a.dot(b.cross(c)) / 6;
  }
  return Math.abs(v);
}
