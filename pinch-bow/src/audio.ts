import type { Material } from "./physics";

/** Small procedural sound effects: no samples, everything is synthesized with Web Audio. */
export class Sfx {
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private lastHit = 0;
  enabled = false;

  /** Must be called from a user gesture (browser autoplay policy). */
  enable(): void {
    if (!this.ctx) {
      const ctx = new AudioContext();
      const comp = ctx.createDynamicsCompressor();
      comp.connect(ctx.destination);
      const out = ctx.createGain();
      out.gain.value = 0.7;
      out.connect(comp);
      const len = ctx.sampleRate;
      const noise = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.ctx = ctx;
      this.out = out;
      this.noise = noise;
    }
    void this.ctx.resume();
    this.enabled = true;
  }

  disable(): void {
    this.enabled = false;
    void this.ctx?.suspend();
  }

  private ready(): { ctx: AudioContext; out: GainNode; t: number } | null {
    if (!this.enabled || !this.ctx || !this.out) return null;
    return { ctx: this.ctx, out: this.out, t: this.ctx.currentTime };
  }

  private env(ctx: AudioContext, t: number, peak: number, attack: number, decay: number): GainNode {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    return g;
  }

  private tone(freq: number, type: OscillatorType, peak: number, decay: number, delay = 0, slideTo?: number): void {
    const r = this.ready();
    if (!r) return;
    const t = r.t + delay;
    const osc = r.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + decay);
    const g = this.env(r.ctx, t, peak, 0.005, decay);
    osc.connect(g).connect(r.out);
    osc.start(t);
    osc.stop(t + decay + 0.05);
  }

  private burst(filter: BiquadFilterType, freq: number, q: number, peak: number, decay: number, delay = 0): void {
    const r = this.ready();
    if (!r || !this.noise) return;
    const t = r.t + delay;
    const src = r.ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = r.ctx.createBiquadFilter();
    f.type = filter;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = this.env(r.ctx, t, peak, 0.003, decay);
    src.connect(f).connect(g).connect(r.out);
    src.start(t, Math.random() * 0.5);
    src.stop(t + decay + 0.05);
  }

  /** The bowstring snaps back after a shot; strength 0..1. */
  twang(strength: number): void {
    const base = 95 + strength * 40;
    this.tone(base, "triangle", 0.35 * (0.4 + strength), 0.5, 0, base * 0.92);
    this.tone(base * 2.01, "sine", 0.12 * strength, 0.35);
    this.burst("bandpass", 1800, 1.2, 0.25 * strength, 0.08);
    this.burst("highpass", 3000, 0.7, 0.15 * strength, 0.25, 0.01);
  }

  /** Short creak while pulling the string; tension 0..1. */
  creak(tension: number): void {
    this.burst("bandpass", 500 + tension * 900, 8, 0.05 + tension * 0.05, 0.06);
  }

  hit(mat: Material | "gem" | "ground", strength: number): void {
    const now = performance.now();
    if (now - this.lastHit < 25) return; // many contacts in the same step sound like one
    this.lastHit = now;
    const s = Math.min(1, strength);
    if (mat === "wood") {
      this.burst("bandpass", 380 + Math.random() * 120, 3, 0.5 * s, 0.12);
      this.tone(160 + Math.random() * 40, "triangle", 0.2 * s, 0.1);
    } else if (mat === "stone") {
      this.burst("lowpass", 260, 1, 0.7 * s, 0.18);
      this.tone(70, "sine", 0.35 * s, 0.2, 0, 50);
    } else if (mat === "glass") {
      this.burst("highpass", 2600, 1, 0.35 * s, 0.12);
      this.tone(2200 + Math.random() * 900, "sine", 0.08 * s, 0.25);
    } else if (mat === "gem") {
      this.tone(1300 + Math.random() * 300, "sine", 0.12 * s, 0.3);
    } else {
      this.burst("lowpass", 180, 1, 0.5 * s, 0.15);
    }
  }

  breakBlock(mat: Material): void {
    if (mat === "glass") {
      for (let i = 0; i < 5; i++) this.tone(1800 + Math.random() * 2600, "sine", 0.07, 0.3 + Math.random() * 0.3, i * 0.02);
      this.burst("highpass", 3500, 0.8, 0.45, 0.35);
    } else if (mat === "stone") {
      this.burst("lowpass", 400, 0.8, 0.8, 0.45);
      this.burst("bandpass", 900, 2, 0.3, 0.2, 0.03);
    } else {
      this.burst("bandpass", 700, 1.5, 0.7, 0.25);
      this.burst("bandpass", 300, 2, 0.5, 0.3, 0.02);
    }
  }

  /** A target crystal shatters: a bright descending arpeggio. */
  shatter(): void {
    const notes = [1568, 1319, 1047, 784];
    notes.forEach((f, i) => this.tone(f, "sine", 0.16, 0.6, i * 0.045));
    this.burst("highpass", 4000, 0.7, 0.4, 0.5);
  }

  /** The bow appears. */
  shimmer(): void {
    [523, 659, 784, 1047, 1319].forEach((f, i) => this.tone(f, "sine", 0.08, 0.7, i * 0.07));
  }

  /** A new arrow orb pops onto the string. */
  pop(): void {
    this.tone(600, "sine", 0.1, 0.12, 0, 900);
  }

  win(): void {
    [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => this.tone(f, "triangle", 0.14, 0.5, i * 0.11));
  }

  lose(): void {
    [392, 330, 262].forEach((f, i) => this.tone(f, "triangle", 0.14, 0.5, i * 0.16));
  }
}
