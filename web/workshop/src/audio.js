// Sound effects are synthesised here; nothing is sampled from the films.
let ctx = null;
export const sound = { on: true, voice: true };

export function unlockAudio() {
  try { ctx ??= new AudioContext(); if (ctx.state === 'suspended') ctx.resume(); } catch { /* no sound available */ }
  return ctx;
}

function tone(f0, f1, t, dur, gain = 0.05, type = 'sine') {
  const o = ctx.createOscillator(), g = ctx.createGain(), s = ctx.currentTime + t;
  o.type = type; o.frequency.setValueAtTime(f0, s); o.frequency.exponentialRampToValueAtTime(f1, s + dur);
  g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(gain, s + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, s + dur);
  o.connect(g).connect(ctx.destination); o.start(s); o.stop(s + dur + 0.05);
}

export function play(name) {
  if (!sound.on || !ctx || ctx.state !== 'running') return;
  if (name === 'boot') { tone(60, 240, 0, 1.6, 0.09, 'triangle'); tone(440, 880, 0.5, 0.5, 0.03); tone(660, 1320, 1.1, 0.7, 0.03); tone(990, 990, 1.7, 0.9, 0.025); }
  if (name === 'add') { tone(320, 960, 0, 0.22, 0.04); tone(1280, 1280, 0.12, 0.18, 0.015); }
  if (name === 'pick') tone(880, 1040, 0, 0.07, 0.025);
  if (name === 'open') { tone(200, 620, 0, 0.5, 0.04, 'triangle'); tone(800, 1500, 0.1, 0.4, 0.012); }
  if (name === 'close') tone(620, 200, 0, 0.45, 0.04, 'triangle');
  if (name === 'remove') tone(500, 120, 0, 0.25, 0.04);
  if (name === 'no') { tone(220, 200, 0, 0.12, 0.05, 'square'); }
}

// Finds two sharp, separate claps. Works on raw sample blocks so it can be tested without a microphone.
export class ClapDetector {
  constructor(rate) { this.rate = rate; this.floor = 0.01; this.claps = []; this.loud = 0; this.t = 0; this.last = 0; this.quietAt = -1; this.peak = 0; this.rough = 0; }
  push(block) {
    const step = Math.round(this.rate * 0.005);
    for (let i = 0; i + step <= block.length; i += step) if (this.#slice(block, i, step)) return true;
    return false;
  }
  #slice(b, from, n) {
    let e = 0, hf = 0, prev = b[Math.max(0, from - 1)];
    for (let i = from; i < from + n; i++) { e += b[i] * b[i]; hf += (b[i] - prev) ** 2; prev = b[i]; }
    const rms = Math.sqrt(e / n), dt = n / this.rate;
    this.t += dt;
    const high = Math.max(0.05, this.floor * 6);
    if (!this.loud) {
      if (rms > high) { this.loud = this.t; this.peak = rms; this.rough = hf / (e + 1e-9); }
      else this.floor += (rms - this.floor) * 0.01;
    } else {
      if (rms > this.peak) this.peak = rms;
      this.rough = Math.max(this.rough, hf / (e + 1e-9));
      if (rms < this.peak * 0.18) {
        const len = this.t - this.loud;
        // A clap is over fast and is full of high frequencies. Speech and music are neither.
        if (len < 0.13 && this.rough > 0.12) this.claps.push(this.loud); else this.claps = [];
        this.loud = 0;
      } else if (this.t - this.loud > 0.4) { this.claps = []; this.floor = Math.max(this.floor, rms * 0.5); this.loud = 0; }
    }
    const c = this.claps;
    while (c.length && this.t - c[0] > 1.3) c.shift();
    if (c.length >= 2) {
      const gap = c[c.length - 1] - c[c.length - 2];
      if (gap >= 0.12 && gap <= 0.9) {
        // Wait a moment, so applause doesn't count as two claps.
        if (c.length > 2) { this.claps = []; return false; }
        if (this.t - c[1] > 0.45) { this.claps = []; return true; }
      } else c.shift();
    }
    return false;
  }
}

let mic = null;
export async function listenForClaps(onDouble) {
  if (mic) return;
  const ac = unlockAudio();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  const src = ac.createMediaStreamSource(stream), det = new ClapDetector(ac.sampleRate);
  // ScriptProcessor keeps running when the window is behind others; a timer would be slowed down.
  const node = ac.createScriptProcessor(1024, 1, 1), mute = ac.createGain();
  mute.gain.value = 0;
  node.onaudioprocess = (e) => { if (det.push(e.inputBuffer.getChannelData(0))) onDouble(); };
  src.connect(node); node.connect(mute).connect(ac.destination);
  mic = { stream, src, node };
}
export function stopListening() {
  if (!mic) return;
  mic.node.onaudioprocess = null; mic.src.disconnect(); mic.node.disconnect();
  mic.stream.getTracks().forEach((t) => t.stop()); mic = null;
}
export const isListening = () => !!mic;

export function speak(text) {
  if (!sound.voice || !('speechSynthesis' in window)) return;
  // Only voices installed on this computer. The others send text to a web service.
  const v = speechSynthesis.getVoices().filter((x) => x.localService && /^en/i.test(x.lang));
  if (!v.length) return;
  const u = new SpeechSynthesisUtterance(text);
  u.voice = v.find((x) => /en-GB/i.test(x.lang)) || v[0]; u.rate = 1.04; u.pitch = 0.9;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
}
