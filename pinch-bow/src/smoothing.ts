/**
 * One Euro filter (Casiez et al., 2012): an adaptive low-pass filter for noisy pointer input.
 * When the signal moves slowly the cutoff frequency is low, so jitter is removed; when it moves
 * fast the cutoff rises, so there is little lag.
 */
class OneEuro1D {
  private x = NaN;
  private dx = 0;
  private t = -1;

  constructor(
    /** Cutoff at rest, Hz: lower = smoother when still. */
    private minCutoff: number,
    /** How fast the cutoff grows with speed: higher = less lag when moving. */
    private beta: number,
    /** Cutoff for the speed estimate, Hz. */
    private dCutoff = 1,
  ) {}

  private static alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  /** value at time tMs (milliseconds) → filtered value. */
  filter(value: number, tMs: number): number {
    if (this.t < 0 || Number.isNaN(this.x)) {
      this.x = value;
      this.t = tMs;
      return value;
    }
    const dt = Math.max(1e-3, (tMs - this.t) / 1000);
    this.t = tMs;
    const rawDx = (value - this.x) / dt;
    this.dx += (rawDx - this.dx) * OneEuro1D.alpha(this.dCutoff, dt);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += (value - this.x) * OneEuro1D.alpha(cutoff, dt);
    return this.x;
  }
}

/**
 * One Euro filter for a 2D point in normalized coordinates (0..1).
 * Defaults are tuned for hand landmarks: still hands jitter by ~0.002, hands move up to ~2 units/s.
 */
export class OneEuro2D {
  private fx: OneEuro1D;
  private fy: OneEuro1D;

  constructor(minCutoff = 1.0, beta = 12) {
    this.fx = new OneEuro1D(minCutoff, beta);
    this.fy = new OneEuro1D(minCutoff, beta);
  }

  filter(x: number, y: number, tMs: number): { x: number; y: number } {
    return { x: this.fx.filter(x, tMs), y: this.fy.filter(y, tMs) };
  }
}
