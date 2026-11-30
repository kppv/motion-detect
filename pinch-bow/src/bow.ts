import type { Vec } from "./view";

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Quadratic Bézier point. */
function quad(a: Vec, c: Vec, b: Vec, t: number): Vec {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
}

/**
 * The bow the player made: a vertical string between yBot and yTop at x, and a wooden limb
 * bulging forward (+x, toward the targets). World coordinates, meters.
 */
export class Bow {
  /** Limb growth animation, 0..1. */
  appear = 0;
  /** How far the string is drawn back, 0..1. */
  draw = 0;
  /** Point where the string is held, or null when it is free. */
  hold: Vec | null = null;
  private vibAmp = 0;
  private vibT = 0;

  constructor(
    public x: number,
    public yBot: number,
    public yTop: number,
  ) {}

  get len(): number {
    return this.yTop - this.yBot;
  }

  get mid(): number {
    return (this.yTop + this.yBot) / 2;
  }

  /** How far the string can be pulled from its rest point. */
  get maxDraw(): number {
    return this.len * 0.7;
  }

  /** Limb tips: they bend forward and inward as the string is drawn. */
  tips(): { top: Vec; bot: Vec } {
    const fwd = this.draw * 0.1 * this.len;
    const inward = this.draw * 0.05 * this.len;
    return {
      top: { x: this.x + fwd, y: this.yTop - inward },
      bot: { x: this.x + fwd, y: this.yBot + inward },
    };
  }

  /** Where the arrow sits when the string is free. */
  nock(): Vec {
    return { x: this.tips().top.x, y: this.mid };
  }

  /** Makes the free string vibrate after a shot; strength 0..1. */
  twang(strength: number): void {
    this.vibAmp = Math.min(0.5, strength * 0.45) * this.len * 0.25;
    this.vibT = 0;
  }

  update(dt: number): void {
    this.vibT += dt;
  }

  private vibration(): number {
    return this.vibAmp * Math.exp(-this.vibT * 5) * Math.cos(this.vibT * Math.PI * 2 * 11);
  }

  drawLimb(ctx: CanvasRenderingContext2D, t: number): void {
    if (this.appear <= 0) return;
    const { top, bot } = this.tips();
    const bulge = this.len * (0.28 + this.draw * 0.06);
    const c = { x: this.x + 2 * bulge, y: this.mid };
    const s0 = 0.5 - this.appear / 2;
    const s1 = 0.5 + this.appear / 2;
    const N = 48;
    const left: Vec[] = [];
    const right: Vec[] = [];
    for (let i = 0; i <= N; i++) {
      const s = lerp(s0, s1, i / N);
      const p = quad(bot, c, top, s);
      const q = quad(bot, c, top, Math.min(1, s + 0.001));
      const r = quad(bot, c, top, Math.max(0, s - 0.001));
      const dx = q.x - r.x;
      const dy = q.y - r.y;
      const l = Math.hypot(dx, dy) || 1;
      const nx = -dy / l;
      const ny = dx / l;
      const grip = Math.exp(-Math.pow((s - 0.5) / 0.07, 2)) * 0.02;
      const th = this.len * (0.012 + 0.026 * Math.sin(Math.PI * s) + grip);
      left.push({ x: p.x + nx * th, y: p.y + ny * th });
      right.push({ x: p.x - nx * th, y: p.y - ny * th });
    }

    // glow behind the limb, stronger while drawn
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = `rgba(255,190,90,${0.12 + this.draw * 0.35})`;
    ctx.lineWidth = this.len * 0.12;
    ctx.lineCap = "round";
    ctx.beginPath();
    for (let i = 0; i <= N; i++) {
      const p = quad(bot, c, top, lerp(s0, s1, i / N));
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
    ctx.restore();

    // wooden body
    const wood = ctx.createLinearGradient(this.x, 0, c.x, 0);
    wood.addColorStop(0, "#5b3416");
    wood.addColorStop(0.5, "#b9783c");
    wood.addColorStop(1, "#e2a964");
    ctx.fillStyle = wood;
    ctx.strokeStyle = "#2e1a0b";
    ctx.lineWidth = this.len * 0.006;
    ctx.lineJoin = "round";
    ctx.beginPath();
    left.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // highlight line along the limb
    ctx.strokeStyle = "rgba(255,235,190,0.45)";
    ctx.lineWidth = this.len * 0.006;
    ctx.beginPath();
    left.forEach((p, i) => {
      const q = { x: lerp(p.x, right[i].x, 0.3), y: lerp(p.y, right[i].y, 0.3) };
      if (i === 0) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
    });
    ctx.stroke();

    // leather grip with wraps
    if (this.appear > 0.2) {
      ctx.save();
      const g = quad(bot, c, top, 0.5);
      ctx.translate(g.x, g.y);
      const gw = this.len * 0.1;
      const gh = this.len * 0.16;
      ctx.fillStyle = "#7a1f2b";
      ctx.beginPath();
      ctx.roundRect(-gw / 2, -gh / 2, gw, gh, gw * 0.3);
      ctx.fill();
      ctx.strokeStyle = "rgba(255,200,170,0.35)";
      ctx.lineWidth = this.len * 0.006;
      for (let i = 1; i < 6; i++) {
        const y = -gh / 2 + (gh * i) / 6;
        ctx.beginPath();
        ctx.moveTo(-gw / 2, y - gh * 0.04);
        ctx.lineTo(gw / 2, y + gh * 0.04);
        ctx.stroke();
      }
      ctx.restore();
    }

    // golden caps at the tips (or sparks at the growing ends)
    const ends = [quad(bot, c, top, s0), quad(bot, c, top, s1)];
    for (const e of ends) {
      if (this.appear < 1) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        const r = this.len * (0.05 + 0.02 * Math.sin(t * 30));
        const g = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, r);
        g.addColorStop(0, "rgba(255,250,220,1)");
        g.addColorStop(1, "rgba(255,180,80,0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(e.x, e.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else {
        ctx.fillStyle = "#f3cf6a";
        ctx.strokeStyle = "#5a3d0c";
        ctx.lineWidth = this.len * 0.005;
        ctx.beginPath();
        ctx.arc(e.x, e.y, this.len * 0.022, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  drawString(ctx: CanvasRenderingContext2D, t: number): void {
    const { top, bot } = this.tips();
    const tension = this.draw;
    const path = () => {
      ctx.beginPath();
      ctx.moveTo(top.x, top.y);
      if (this.hold) {
        ctx.lineTo(this.hold.x, this.hold.y);
        ctx.lineTo(bot.x, bot.y);
      } else {
        const off = this.vibration() + Math.sin(t * 2.3) * this.len * 0.002;
        ctx.quadraticCurveTo(top.x + 2 * off, this.mid, bot.x, bot.y);
      }
    };
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = `rgba(255,${200 - tension * 80},${140 - tension * 90},${0.25 + tension * 0.35})`;
    ctx.lineWidth = this.len * (0.03 + tension * 0.02);
    path();
    ctx.stroke();
    ctx.restore();
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = `rgb(255,${250 - tension * 60},${235 - tension * 140})`;
    ctx.lineWidth = this.len * 0.007;
    path();
    ctx.stroke();
    ctx.restore();
  }
}

/** A wobbly glowing elastic between two points (the string being stretched by both hands). */
export function drawElastic(ctx: CanvasRenderingContext2D, a: Vec, b: Vec, t: number, ok: boolean): void {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1e-3) return;
  const nx = -(b.y - a.y) / len;
  const ny = (b.x - a.x) / len;
  const amp = Math.min(0.25, len * 0.03);
  const path = () => {
    ctx.beginPath();
    for (let i = 0; i <= 40; i++) {
      const u = i / 40;
      const w = amp * Math.sin(Math.PI * u) * Math.sin(t * 18 + u * 9) * 0.6;
      const x = lerp(a.x, b.x, u) + nx * w;
      const y = lerp(a.y, b.y, u) + ny * w;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  };
  const color = ok ? "255,215,140" : "170,180,255";
  ctx.save();
  ctx.lineCap = "round";
  ctx.globalCompositeOperation = "lighter";
  ctx.strokeStyle = `rgba(${color},0.3)`;
  ctx.lineWidth = 0.35;
  path();
  ctx.stroke();
  ctx.strokeStyle = `rgba(${color},1)`;
  ctx.lineWidth = 0.06;
  path();
  ctx.stroke();
  ctx.restore();
}

/** The projectile: a glowing ember with eyes that look where it flies. */
export function drawOrb(
  ctx: CanvasRenderingContext2D,
  p: Vec,
  r: number,
  t: number,
  look: Vec,
  alpha = 1,
  angle = 0,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(p.x, p.y);

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const glowR = r * (2.6 + 0.2 * Math.sin(t * 6));
  const glow = ctx.createRadialGradient(0, 0, r * 0.5, 0, 0, glowR);
  glow.addColorStop(0, "rgba(255,190,90,0.55)");
  glow.addColorStop(1, "rgba(255,120,60,0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, 0, glowR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const body = ctx.createRadialGradient(-r * 0.35, r * 0.4, r * 0.1, 0, 0, r);
  body.addColorStop(0, "#fff6c8");
  body.addColorStop(0.45, "#ffc24b");
  body.addColorStop(1, "#e2551e");
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(110,30,10,0.6)";
  ctx.lineWidth = r * 0.08;
  ctx.stroke();

  // swirl marking that shows the rotation
  ctx.save();
  ctx.rotate(angle);
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = r * 0.1;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.7, 0.3, 1.6);
  ctx.stroke();
  ctx.restore();

  // eyes
  const l = Math.hypot(look.x, look.y);
  const lx = l > 1e-3 ? look.x / l : 1;
  const ly = l > 1e-3 ? look.y / l : 0;
  const blink = Math.sin(t * 1.3) > 0.985 ? 0.15 : 1;
  for (const side of [-1, 1]) {
    const ex = r * 0.3 * side + lx * r * 0.15;
    const ey = r * 0.15 + ly * r * 0.1;
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.ellipse(ex, ey, r * 0.2, r * 0.24 * blink, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#2a1208";
    ctx.beginPath();
    ctx.ellipse(ex + lx * r * 0.08, ey + ly * r * 0.08, r * 0.1, r * 0.12 * blink, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
