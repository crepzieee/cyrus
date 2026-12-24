// Runs on the browser's audio thread: gathers microphone sound and passes it on in small pieces.
registerProcessor("mic", class extends AudioWorkletProcessor {
  constructor() { super(); this.piece = new Int16Array(2048); this.n = 0; }
  process([[sound]]) {
    for (const v of sound || []) {
      this.piece[this.n++] = Math.max(-1, Math.min(1, v)) * 32767;
      if (this.n === this.piece.length) { this.port.postMessage(this.piece.slice()); this.n = 0; }
    }
    return true;
  }
});

// Listens for two claps. It looks only at how loud and how sharp the sound is and keeps no recording.
// What counts is relative to the room, because laptop microphones differ a lot in how loud a clap comes out.
registerProcessor("claps", class extends AudioWorkletProcessor {
  constructor() { super(); this.t = 0; this.room = 0.004; this.past = [0, 0, 0, 0]; this.hit = null; this.claps = []; this.wait = 0.4; this.told = 0; this.busy = -1; }
  tell(what, h) { this.port.postMessage({ what, top: +h.top.toFixed(4), room: +this.room.toFixed(4), sharp: +h.sharp.toFixed(3), left: +h.left.toFixed(2) }); }
  process([[sound]]) {
    if (!sound) return true;
    let sum = 0, turns = 0, last = 0;
    for (const v of sound) { sum += v * v; if ((v > 0) !== (last > 0)) turns++; last = v; }
    const loud = Math.sqrt(sum / sound.length), pitch = turns / sound.length * sampleRate / 2, step = sound.length / sampleRate, h = this.hit;
    this.t += step;
    if (h) { // a clap is over almost at once, apart from the room's echo. Speech and music carry on.
      const age = this.t - h.t;
      if (loud > h.top) { h.top = loud; h.peak = this.t; }
      if (age < 0.012) { h.sum += pitch * loud; h.weight += loud; }
      if (age > 0.1) { h.tail += loud; h.n++; }
      if (age > 0.15) {
        h.sharp = h.sum / h.weight / 1000; h.left = h.tail / h.n / h.top;
        // Keys on a keyboard are sharper than hands. The first clap also has to come after a quiet moment.
        const clap = h.sharp > 0.55 && h.sharp < 5.5 && h.left < 0.3 && h.peak - h.t < 0.02 && (this.claps.length || h.t - this.busy > 0.7);
        this.busy = h.t;
        if (clap) { this.claps.push(h); if (this.claps.length === 1) this.tell("one", h); }
        else { this.claps = []; if (this.t - this.told > 2) { this.told = this.t; this.tell("other", h); } }
        this.hit = null;
      }
    } else if (this.t > this.wait) {
      if (loud > 0.012 && loud > this.room * 5 && loud > this.past[0] * 3) this.hit = { t: this.t, peak: this.t, top: loud, sum: pitch * loud, weight: loud, tail: 0, n: 0 };
      else this.room += (loud - this.room) * (loud > this.room ? 0.003 : 0.03);
    }
    this.past.push(loud); this.past.shift();
    const c = this.claps;
    if (c.length > 2) { c.length = 0; this.wait = this.t + 1; } // applause, not a signal
    else if (c.length === 2 && this.t - c[1].t > 0.5 && !this.hit) { // nothing followed the second one
      const apart = c[1].t - c[0].t, alike = c[0].top / c[1].top; this.claps = [];
      if (apart < 1.1 && alike > 0.15 && alike < 6.7) this.tell("two", c[1]);
    } else if (c.length === 1 && this.t - c[0].t > 1.3) c.length = 0;
    return true;
  }
});
