import { build } from 'esbuild'; import fs from 'fs'; import zlib from 'zlib';
const r = (f) => fs.readFileSync(f, 'utf8'), base = { bundle: true, minify: true, write: false, legalComments: 'none', target: 'es2022' };
const worker = { name: 'worker', setup(b) {
  b.onResolve({ filter: /^worker:/ }, () => ({ path: 'w', namespace: 'w' }));
  b.onLoad({ filter: /.*/, namespace: 'w' }, async () => ({ loader: 'text', contents: (await build({ ...base, entryPoints: ['src/hands-worker.js'], format: 'iife' })).outputFiles[0].text }));
} };
const js = (await build({ ...base, entryPoints: ['src/main.js'], format: 'iife', plugins: [worker] })).outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const html = r('src/index.html').replace('/*CSS*/', () => r('src/style.css'));
const w = 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal';
const z = (f) => zlib.gzipSync(fs.readFileSync(f), { level: 9 }).toString('base64');
const hands = `window.CYRUS_HANDS={loader:"${z(w + '.js')}",wasm:"${z(w + '.wasm')}",model:"${z('model/hand_landmarker.task')}"};`;
fs.mkdirSync('dist/workshop', { recursive: true });
fs.writeFileSync('dist/workshop/index.html', html.replace('/*JS*/', () => js));
fs.writeFileSync('dist/workshop/hands.js', hands);
fs.writeFileSync('dist/Cyrus Workshop.html', html.replace('/*JS*/', () => hands + '</script><script>' + js));
for (const f of ['dist/workshop/index.html', 'dist/workshop/hands.js', 'dist/Cyrus Workshop.html']) console.log(f, (fs.statSync(f).size / 1e6).toFixed(2), 'MB');
