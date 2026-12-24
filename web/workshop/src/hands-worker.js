import { HandLandmarker } from '@mediapipe/tasks-vision';
let hands = null;
self.onmessage = async ({ data }) => {
  if (data.start) {
    const make = (delegate) => HandLandmarker.createFromOptions({ wasmLoaderPath: data.loader, wasmBinaryPath: data.wasm }, {
      baseOptions: { modelAssetBuffer: new Uint8Array(data.model.slice(0)), delegate }, runningMode: 'VIDEO', numHands: 2,
      minHandDetectionConfidence: 0.55, minTrackingConfidence: 0.5,
    });
    let used = data.delegate;
    try {
      try { hands = await make(used); } catch (e) { if (used === 'CPU') throw e; used = 'CPU'; hands = await make('CPU'); }
      postMessage({ ready: used });
    } catch (e) { postMessage({ error: String(e?.message || e) }); }
  } else if (data.frame) {
    const t0 = performance.now();
    try {
      const r = hands.detectForVideo(data.frame, data.t);
      postMessage({ hands: r.landmarks.map((l) => l.map((p) => [p.x, p.y])), ms: performance.now() - t0 });
    } catch (e) { postMessage({ error: String(e?.message || e) }); }
    data.frame.close();
  }
};
