import { GEM_HALF_H, type Material, type Physics } from "./physics";

const POST_W = 0.4;
const PLANK_H = 0.35;

/** Builds structures relative to a level origin (x0) on the ground. */
class Builder {
  gems = 0;
  private hue = 0;
  constructor(private ph: Physics, private x0: number) {}

  post(x: number, y: number, h: number, m: Material): void {
    this.ph.addBlock(m, this.x0 + x, y + h / 2, POST_W, h);
  }

  plank(x: number, y: number, w: number, m: Material): number {
    this.ph.addBlock(m, this.x0 + x, y + PLANK_H / 2, w, PLANK_H);
    return y + PLANK_H;
  }

  /** Two posts with a plank on top, centered at x; returns the top y. */
  frame(x: number, y: number, w: number, h: number, m: Material, plank: Material = m): number {
    this.post(x - w / 2 + POST_W / 2, y, h, m);
    this.post(x + w / 2 - POST_W / 2, y, h, m);
    return this.plank(x, y + h, w, plank);
  }

  /** A target crystal standing on y. */
  gem(x: number, y: number): void {
    this.ph.addGem(this.x0 + x, y + GEM_HALF_H, [280, 190, 320, 160, 45][this.hue++ % 5]);
    this.gems++;
  }
}

export interface Level {
  name: string;
  shots: number;
  /** Half width of the structure, meters: used to place it at the right edge. */
  halfW: number;
  build(b: Builder): void;
}

export const LEVELS: Level[] = [
  {
    name: "First shot",
    shots: 3,
    halfW: 1.6,
    build(b) {
      const top = b.frame(0, 0, 3, 2.2, "wood");
      b.gem(0, 0);
      b.gem(0, top);
    },
  },
  {
    name: "Glass roof",
    shots: 4,
    halfW: 3.3,
    build(b) {
      const t1 = b.frame(-1.55, 0, 3, 2, "wood");
      b.frame(1.55, 0, 3, 2, "wood");
      b.gem(-1.55, 0);
      b.gem(1.55, 0);
      const t2 = b.frame(0, t1, 3, 1.8, "glass");
      b.gem(0, t1);
      b.gem(0, t2);
    },
  },
  {
    name: "Tower",
    shots: 4,
    halfW: 3,
    build(b) {
      const t1 = b.frame(0, 0, 3.2, 2, "stone");
      const t2 = b.frame(0, t1, 3.2, 2, "wood");
      const t3 = b.frame(0, t2, 2.6, 1.6, "glass", "wood");
      b.gem(0, 0);
      b.gem(0, t1);
      b.gem(0, t2);
      b.gem(0, t3);
      b.post(-2.6, 0, 1.6, "stone");
      b.gem(-1.95, 0);
    },
  },
  {
    name: "Pyramid",
    shots: 5,
    halfW: 5.1,
    build(b) {
      const t1 = b.frame(-3.4, 0, 3.2, 1.8, "wood");
      b.frame(0, 0, 3.2, 1.8, "stone");
      b.frame(3.4, 0, 3.2, 1.8, "wood");
      const t2 = b.frame(-1.7, t1, 3.2, 1.8, "glass", "wood");
      b.frame(1.7, t1, 3.2, 1.8, "glass", "wood");
      const t3 = b.frame(0, t2, 3.2, 1.8, "wood");
      b.gem(0, 0);
      b.gem(-2.2, t1);
      b.gem(2.2, t1);
      b.gem(0, t2);
      b.gem(0, t3);
    },
  },
  {
    name: "Twin towers",
    shots: 5,
    halfW: 4.6,
    build(b) {
      for (const x of [-3, 3]) {
        const t1 = b.frame(x, 0, 2.4, 2.4, "wood");
        const t2 = b.frame(x, t1, 2.4, 2.4, "glass", "stone");
        b.gem(x, 0);
        b.gem(x, t1);
        b.gem(x, t2);
      }
      b.gem(0, b.frame(0, 0, 1.2, 1.2, "stone"));
    },
  },
];

/** Builds a level at the right edge of the view; returns the number of crystals. */
export function buildLevel(ph: Physics, level: Level, fieldW: number): number {
  const x0 = fieldW - 1.8 - level.halfW;
  const b = new Builder(ph, x0);
  level.build(b);
  return b.gems;
}
