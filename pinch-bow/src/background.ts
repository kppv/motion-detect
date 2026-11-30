import type { View } from "./view";

interface Cloud {
  x: number;
  y: number;
  w: number;
  speed: number;
  /** Pre-rendered soft sprite. */
  sprite: HTMLCanvasElement;
}

/** A soft cloud: many blurred, flattened puffs rendered once into a sprite. */
function cloudSprite(w: number, r: () => number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.ceil(w * 1.4);
  c.height = Math.ceil(w * 0.5);
  const ctx = c.getContext("2d")!;
  ctx.translate(c.width / 2, c.height * 0.6);
  ctx.scale(1, 0.45);
  for (let i = 0; i < 14; i++) {
    const x = (r() - 0.5) * w * 0.9;
    const y = (r() - 0.6) * w * 0.25;
    const rad = w * (0.12 + r() * 0.16);
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, "rgba(255,220,235,0.35)");
    g.addColorStop(0.6, "rgba(255,200,225,0.15)");
    g.addColorStop(1, "rgba(255,190,220,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }
  return c;
}

/** Seeded random, so the landscape does not change on resize. */
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/**
 * Dusk landscape: sky gradient with a sun, twinkling stars, drifting clouds,
 * two mountain ridges and grassy ground. Static layers are pre-rendered on resize.
 */
export class Background {
  private sky = document.createElement("canvas");
  private land = document.createElement("canvas");
  private stars: { x: number; y: number; r: number; p: number }[] = [];
  private clouds: Cloud[] = [];

  constructor(private view: View) {}

  resize(): void {
    const { W, H, groundY } = this.view;
    for (const c of [this.sky, this.land]) {
      c.width = W;
      c.height = H;
    }
    this.paintSky(W, H, groundY);
    this.paintLand(W, H, groundY);

    const r = rng(7);
    this.stars = Array.from({ length: 140 }, () => ({
      x: r() * W,
      y: Math.pow(r(), 1.8) * groundY * 0.6,
      r: (0.4 + r() * 1.2) * this.view.dpr,
      p: r() * Math.PI * 2,
    }));
    this.clouds = Array.from({ length: 5 }, (_, i) => {
      const w = (0.18 + r() * 0.16) * W;
      return {
        x: r() * W,
        y: (0.15 + r() * 0.4) * groundY,
        w,
        speed: (4 + r() * 8) * this.view.dpr * (i % 2 ? 1 : 0.6),
        sprite: cloudSprite(w, r),
      };
    });
  }

  private paintSky(W: number, H: number, groundY: number): void {
    const ctx = this.sky.getContext("2d")!;
    const g = ctx.createLinearGradient(0, 0, 0, groundY);
    g.addColorStop(0, "#0d1033");
    g.addColorStop(0.45, "#3a2a6e");
    g.addColorStop(0.75, "#b4547a");
    g.addColorStop(0.92, "#ff9a62");
    g.addColorStop(1, "#ffcf8a");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    const sx = W * 0.64;
    const sy = groundY * 0.8;
    const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, H * 0.6);
    glow.addColorStop(0, "rgba(255,220,150,0.75)");
    glow.addColorStop(0.15, "rgba(255,170,110,0.35)");
    glow.addColorStop(1, "rgba(255,120,120,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#fff1c9";
    ctx.beginPath();
    ctx.arc(sx, sy, H * 0.055, 0, Math.PI * 2);
    ctx.fill();
  }

  private paintLand(W: number, H: number, groundY: number): void {
    const ctx = this.land.getContext("2d")!;
    ctx.clearRect(0, 0, W, H);
    const r = rng(42);
    const ridge = (base: number, amp: number, color: string | CanvasGradient, freq: number) => {
      const phases = [r() * 6, r() * 6, r() * 6];
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (let x = 0; x <= W; x += 4) {
        const u = (x / W) * freq;
        const y =
          base -
          amp *
            (0.55 * Math.sin(u * 2.1 + phases[0]) +
              0.3 * Math.sin(u * 4.7 + phases[1]) +
              0.15 * Math.sin(u * 11.3 + phases[2]));
        ctx.lineTo(x, y);
      }
      ctx.lineTo(W, H);
      ctx.closePath();
      ctx.fill();
    };
    const far = ctx.createLinearGradient(0, groundY * 0.5, 0, groundY);
    far.addColorStop(0, "#6a4a8c");
    far.addColorStop(1, "#c06a7e");
    ridge(groundY * 0.8, groundY * 0.14, far, 3);
    const near = ctx.createLinearGradient(0, groundY * 0.6, 0, groundY);
    near.addColorStop(0, "#3a2a5c");
    near.addColorStop(1, "#5a3a62");
    ridge(groundY * 0.92, groundY * 0.08, near, 5);

    // haze over the ridges
    const haze = ctx.createLinearGradient(0, groundY * 0.75, 0, groundY);
    haze.addColorStop(0, "rgba(255,170,130,0)");
    haze.addColorStop(1, "rgba(255,170,130,0.25)");
    ctx.fillStyle = haze;
    ctx.fillRect(0, groundY * 0.75, W, groundY * 0.25);

    // ground: grass strip and soil
    const soil = ctx.createLinearGradient(0, groundY, 0, H);
    soil.addColorStop(0, "#3c7a3e");
    soil.addColorStop(0.08, "#2b5e33");
    soil.addColorStop(0.2, "#3b2c25");
    soil.addColorStop(1, "#1b1310");
    ctx.fillStyle = soil;
    ctx.fillRect(0, groundY, W, H - groundY);
    ctx.fillStyle = "rgba(160,230,120,0.6)";
    ctx.fillRect(0, groundY, W, Math.max(2, H * 0.003));

    // grass tufts along the edge
    const s = this.view.s;
    ctx.strokeStyle = "#4f9a4a";
    ctx.lineCap = "round";
    for (let x = 0; x < W; x += s * 0.12) {
      const h = s * (0.08 + r() * 0.18);
      const lean = (r() - 0.5) * s * 0.1;
      ctx.lineWidth = Math.max(1, s * 0.025);
      ctx.globalAlpha = 0.5 + r() * 0.5;
      ctx.beginPath();
      ctx.moveTo(x, groundY + 2);
      ctx.quadraticCurveTo(x + lean * 0.3, groundY - h * 0.6, x + lean, groundY - h);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // pebbles in the soil
    for (let i = 0; i < 60; i++) {
      ctx.fillStyle = `rgba(${90 + r() * 40},${70 + r() * 30},${60 + r() * 30},0.5)`;
      ctx.beginPath();
      ctx.ellipse(r() * W, groundY + (0.25 + r() * 0.75) * (H - groundY), s * (0.05 + r() * 0.08), s * (0.03 + r() * 0.04), 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  draw(ctx: CanvasRenderingContext2D, t: number, dt: number): void {
    const { W } = this.view;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.sky, 0, 0);

    ctx.fillStyle = "#fff";
    for (const st of this.stars) {
      ctx.globalAlpha = 0.25 + 0.5 * (0.5 + 0.5 * Math.sin(t * 1.7 + st.p * 3)) * (1 - st.y / this.view.groundY);
      ctx.beginPath();
      ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const c of this.clouds) {
      c.x += c.speed * dt;
      if (c.x - c.w > W) c.x = -c.w;
      ctx.drawImage(c.sprite, c.x - c.sprite.width / 2, c.y - c.sprite.height / 2);
    }
    ctx.globalAlpha = 1;
    ctx.drawImage(this.land, 0, 0);
  }
}
