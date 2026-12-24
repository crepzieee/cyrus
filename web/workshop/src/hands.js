import workerSource from 'worker:./hands-worker.js';

const gunzip = async (b64, type) => {
  const bytes = Uint8Array.from(atob(b64.trim()), (c) => c.charCodeAt(0));
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')), { headers: { 'content-type': type } }).blob();
};

// The tracker files sit in hands.js next to the page and are only read when hand control is switched on.
async function assets() {
  if (!window.CYRUS_HANDS) await new Promise((ok, no) => {
    const s = document.createElement('script'); s.src = 'hands.js'; s.onload = ok;
    s.onerror = () => no(new Error('hands.js is missing. It has to sit in the same folder as this page.')); document.head.append(s);
  });
  return window.CYRUS_HANDS;
}

export class Hands {
  constructor(video, onHands) { this.video = video; this.onHands = onHands; this.state = [{}, {}]; this.ms = 0; this.running = false; }
  async start() {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, frameRate: 24 } });
    this.stream = stream;
    try {
      this.video.srcObject = stream; await this.video.play();
      const a = await assets();
      const [loader, wasm, model] = await Promise.all([gunzip(a.loader, 'text/javascript'), gunzip(a.wasm, 'application/wasm'), gunzip(a.model, 'application/octet-stream')]);
      this.urls = [new Blob([workerSource], { type: 'text/javascript' }), loader, wasm].map((b) => URL.createObjectURL(b));
      this.worker = new Worker(this.urls[0]);
      const delegate = new URLSearchParams(location.search).get('hands') === 'cpu' ? 'CPU' : 'GPU';
      this.delegate = await new Promise(async (ok, no) => {
        this.worker.onmessage = ({ data }) => (data.error ? no(new Error(data.error)) : ok(data.ready));
        this.worker.onerror = (e) => no(new Error(e.message || 'The hand tracker could not start.'));
        const buf = await model.arrayBuffer();
        this.worker.postMessage({ start: true, loader: this.urls[1], wasm: this.urls[2], model: buf, delegate }, [buf]);
      });
    } catch (e) { this.stop(); throw e; }
    this.running = true;
    this.worker.onmessage = ({ data }) => {
      this.busy = false;
      if (data.error) { console.warn('Hand tracking:', data.error); return; }
      this.ms = this.ms ? this.ms * 0.9 + data.ms * 0.1 : data.ms;
      if (this.running) this.onHands(this.read(data.hands));
    };
    this.timer = setInterval(() => this.tick(), 50); // at most 20 looks a second
  }
  async tick() {
    if (this.busy || !this.running || document.hidden || this.video.readyState < 2) return;
    this.busy = true;
    try {
      const frame = await createImageBitmap(this.video);
      if (!this.running) { frame.close(); return; }
      this.worker.postMessage({ frame, t: performance.now() }, [frame]);
    } catch { this.busy = false; }
  }
  // Mirrors the picture, matches hands to the ones seen last time, smooths them and finds pinches.
  read(raw) {
    const found = raw.map((l) => {
      const p = l.map(([x, y]) => [1 - x, y]);
      const dist = (a, b) => Math.hypot((p[a][0] - p[b][0]) * 4 / 3, p[a][1] - p[b][1]);
      return { p, x: (p[4][0] + p[8][0]) / 2, y: (p[4][1] + p[8][1]) / 2, gap: dist(4, 8) / Math.max(0.02, dist(0, 9)) };
    });
    const slots = [null, null];
    const near = (f, s) => (s.seen ? Math.hypot(f.x - s.rx, f.y - s.ry) : 9);
    if (found.length === 1) slots[near(found[0], this.state[0]) <= near(found[0], this.state[1]) ? 0 : 1] = found[0];
    else if (found.length > 1) {
      const [a, b] = found, s = this.state;
      const keep = near(a, s[0]) + near(b, s[1]), swap = near(b, s[0]) + near(a, s[1]);
      if (swap < keep) { slots[0] = b; slots[1] = a; } else { slots[0] = a; slots[1] = b; }
    }
    return this.state.map((s, i) => {
      const f = slots[i];
      if (!f) { s.miss = (s.miss || 0) + 1; if (s.miss > 4) { s.seen = false; s.pinch = false; } return { ...s }; }
      const k = s.seen ? Math.min(0.85, 0.25 + Math.hypot(f.x - s.rx, f.y - s.ry) * 8) : 1;
      s.rx = s.seen ? s.rx + (f.x - s.rx) * k : f.x; s.ry = s.seen ? s.ry + (f.y - s.ry) * k : f.y;
      // The middle of the camera picture covers the whole screen, so arms don't have to stretch.
      s.x = Math.min(1, Math.max(0, (s.rx - 0.15) / 0.7)); s.y = Math.min(1, Math.max(0, (s.ry - 0.12) / 0.66));
      s.pinch = s.pinch ? f.gap < 0.5 : f.gap < 0.32;
      s.p = f.p; s.seen = true; s.miss = 0;
      return { ...s };
    });
  }
  stop() {
    this.running = false; clearInterval(this.timer); this.worker?.terminate(); this.worker = null;
    this.stream?.getTracks().forEach((t) => t.stop()); this.video.srcObject = null;
    this.urls?.forEach((u) => URL.revokeObjectURL(u)); this.urls = null; this.state = [{}, {}]; this.busy = false; this.ms = 0;
  }
}
