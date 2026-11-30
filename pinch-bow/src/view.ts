/** Meters of world visible above the ground. */
export const WORLD_H = 13.5;
/** Ground line position, fraction of the screen height from the top. */
export const GROUND_FRAC = 0.88;
/** Widest play field, meters: on wider screens the field is centered and the landscape fills the rest. */
export const MAX_FIELD_W = 30;
/** Narrowest play field, meters: on narrow screens the scale shrinks and more sky shows instead. */
export const MIN_FIELD_W = 27;

export interface Vec {
  x: number;
  y: number;
}

/**
 * Screen ↔ world mapping. The world is in meters with y up and the ground at y = 0;
 * the canvas is in device pixels.
 */
export class View {
  dpr = 1;
  /** Canvas size, device pixels. */
  W = 1;
  H = 1;
  /** Pixels per meter. */
  s = 1;
  /** Ground line, device pixels from the top. */
  groundY = 1;
  /** Visible world width, meters. */
  viewW = 1;
  /** Play field width (bow on the left edge, towers on the right), meters. */
  fieldW = 1;
  /** Screen-left offset of the field, meters: world x = 0 is at this distance from the left edge. */
  x0 = 0;

  resize(canvas: HTMLCanvasElement): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.W = Math.round(window.innerWidth * this.dpr);
    this.H = Math.round(window.innerHeight * this.dpr);
    canvas.width = this.W;
    canvas.height = this.H;
    this.groundY = this.H * GROUND_FRAC;
    this.s = Math.min(this.groundY / WORLD_H, this.W / MIN_FIELD_W);
    this.viewW = this.W / this.s;
    this.fieldW = Math.min(this.viewW, MAX_FIELD_W);
    this.x0 = (this.viewW - this.fieldW) / 2;
  }

  /** Normalized screen point (0..1) → world. */
  fromNormalized(p: Vec): Vec {
    return { x: (p.x * this.W) / this.s - this.x0, y: (this.groundY - p.y * this.H) / this.s };
  }

  /** Client (CSS pixel) point → world. */
  fromClient(cx: number, cy: number): Vec {
    return { x: (cx * this.dpr) / this.s - this.x0, y: (this.groundY - cy * this.dpr) / this.s };
  }

  /** World → device pixels. */
  toScreen(p: Vec): Vec {
    return { x: (p.x + this.x0) * this.s, y: this.groundY - p.y * this.s };
  }

  /** Sets a canvas transform that draws in world meters (y up). */
  applyWorld(ctx: CanvasRenderingContext2D, shake: Vec = { x: 0, y: 0 }): void {
    ctx.setTransform(this.s, 0, 0, -this.s, this.x0 * this.s + shake.x, this.groundY + shake.y);
  }
}
