/**
 * Plucked string synthesis (Karplus–Strong) with Web Audio.
 * Each pluck renders a short buffer: a noise burst fed through a delay line
 * with an averaging filter. This gives a natural decay where high frequencies fade faster.
 */
export class StringSynth {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  /** Sound is on by default; the button only mutes it. */
  muted = false;

  /**
   * Creates the audio graph. Browsers keep the context suspended until a real user gesture,
   * so this is called on load and again from the first click / key press to resume it.
   */
  async start(): Promise<void> {
    if (!this.ctx) {
      const ctx = new AudioContext();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 4;
      comp.connect(ctx.destination);

      this.master = ctx.createGain();
      this.master.gain.value = 0.8;
      const dry = ctx.createGain();
      dry.gain.value = 1;
      const wet = ctx.createGain();
      wet.gain.value = 0.25;
      const reverb = ctx.createConvolver();
      reverb.buffer = makeImpulse(ctx, 2.2);
      this.master.connect(dry).connect(comp);
      this.master.connect(reverb).connect(wet).connect(comp);
      this.ctx = ctx;
    }
    if (this.ctx.state !== "running") await this.ctx.resume();
  }

  get running() {
    return this.ctx?.state === "running";
  }

  /**
   * @param freq frequency, Hz
   * @param strength 0..1, loudness and brightness (a faster finger gives a brighter sound)
   * @param pan -1 (left) .. 1 (right)
   */
  pluck(freq: number, strength: number, pan: number) {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    if (ctx.state !== "running") {
      // works once the page has had any user gesture; harmless before that
      void ctx.resume();
      return;
    }
    const sr = ctx.sampleRate;

    // The averaging filter adds half a sample of delay: period = N + 0.5.
    // An integer N cannot hit the exact frequency, so playbackRate fine-tunes the pitch.
    const n = Math.max(2, Math.floor(sr / freq - 0.5));
    const rate = (freq * (n + 0.5)) / sr;

    const dur = 3;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(1, len, sr);
    const y = buf.getChannelData(0);

    // Excitation: noise low-passed by pluck strength (a soft pluck sounds darker)
    const brightness = 0.15 + 0.75 * strength;
    let lp = 0;
    let mean = 0;
    for (let i = 0; i < n; i++) {
      lp += brightness * (Math.random() * 2 - 1 - lp);
      y[i] = lp;
      mean += lp;
    }
    mean /= n;
    let peak = 1e-6;
    for (let i = 0; i < n; i++) {
      y[i] -= mean; // remove the DC offset, otherwise it clicks
      peak = Math.max(peak, Math.abs(y[i]));
    }
    for (let i = 0; i < n; i++) y[i] /= peak;

    const decay = 0.997;
    for (let i = n; i < len; i++) {
      y[i] = decay * 0.5 * (y[i - n] + (i - n - 1 >= 0 ? y[i - n - 1] : 0));
    }
    // Fade out the tail so the end of the buffer does not click
    const fade = Math.floor(sr * 0.05);
    for (let i = 0; i < fade; i++) y[len - 1 - i] *= i / fade;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.value = 0.15 + 0.45 * strength;
    const panner = ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    src.connect(gain).connect(panner).connect(this.master);
    src.start();
  }
}

/** Room impulse response: stereo noise with an exponential decay. */
function makeImpulse(ctx: AudioContext, seconds: number): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
  }
  return buf;
}
