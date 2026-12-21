'use strict';
/* Fully procedural, created only after the user turns sound on. */
class Soundscape {
  constructor() { this.ctx = null; }

  noise(seconds, brown) {
    const c = this.ctx, buf = c.createBuffer(1, c.sampleRate * seconds, c.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      if (brown) { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; } else d[i] = w * 0.5;
    }
    const src = c.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.start();
    return src;
  }

  chain(source, type, freq, q) {
    const f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    f.type = type; f.frequency.value = freq; f.Q.value = q || 0.7;
    g.gain.value = 0;
    source.connect(f).connect(g).connect(this.master);
    return g;
  }

  build() {
    const C = window.AudioContext || window.webkitAudioContext;
    this.ctx = new C();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(this.ctx.destination);
    this.city = this.chain(this.noise(6, true), 'lowpass', 260);
    this.air = this.chain(this.noise(4, false), 'bandpass', 700, 0.4);
    this.rain = this.chain(this.noise(3, false), 'highpass', 1400, 0.3);
    this.rainLow = this.chain(this.noise(5, true), 'lowpass', 900);
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 120;
    osc.start();
    this.buzz = this.chain(osc, 'bandpass', 1900, 3);
  }

  setOn(on) {
    if (on && !this.ctx) this.build();
    if (!this.ctx) return;
    if (on) this.ctx.resume();
    this.on = on;
    this.master.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.3);
    if (!on) setTimeout(() => { if (!this.on) this.ctx.suspend(); }, 1500);
  }

  update(state, lampFacing) {
    if (!this.ctx || !this.on || !state.fx) return;
    const t = this.ctx.currentTime, fx = state.fx;
    const set = (g, v) => g.gain.setTargetAtTime(v, t, 0.12);
    set(this.city, 0.10 + 0.08 * fx.ambient);
    set(this.air, 0.006 + 0.008 * fx.ambient);
    set(this.rain, 0.11 * fx.rain);
    set(this.rainLow, 0.16 * fx.rain);
    set(this.buzz, 0.09 * fx.lampOn * lampFacing * fx.flicker * (fx.flicker < 0.9 ? 1.6 : 0.7));
  }
}
