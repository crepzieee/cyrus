import * as THREE from 'three';
// Binary STL in millimetres, with Z up the way 3D printing software expects.
export function toSTL(meshes) {
  let tris = 0;
  const count = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;
  meshes.forEach(({ geometry }) => { tris += count(geometry); });
  const out = new DataView(new ArrayBuffer(84 + tris * 50));
  out.setUint32(80, tris, true);
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], n = new THREE.Vector3(), e = new THREE.Vector3();
  let o = 84;
  for (const { geometry: g, matrix } of meshes) {
    const p = g.attributes.position, ix = g.index;
    for (let i = 0; i < count(g); i++) {
      v.forEach((q, k) => { const j = i * 3 + k; q.fromBufferAttribute(p, ix ? ix.getX(j) : j).applyMatrix4(matrix); q.set(q.x, -q.z, q.y); });
      n.subVectors(v[1], v[0]).cross(e.subVectors(v[2], v[0])).normalize();
      for (const q of [n, ...v]) { out.setFloat32(o, q.x, true); out.setFloat32(o + 4, q.y, true); out.setFloat32(o + 8, q.z, true); o += 12; }
      o += 2;
    }
  }
  return out.buffer;
}
