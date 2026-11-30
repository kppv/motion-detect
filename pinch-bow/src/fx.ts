import type { Vec } from "./view";

type Kind = "chip" | "shard" | "spark" | "smoke" | "confetti";

interface Particle {
  kind: Kind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vr: number;
  size: number;
  life: number;
  maxLife: number;
  color: string;
  gravity: number;
}

interface Ring {
  x: number;
  y: number;
  r: number;
  maxR: number;
  life: number;
  maxLife: number;
  color: string;
}

interface Popup {
  text: string;
  x: number;
  y: number;
  life: number;
  color: string;
  size: number;
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T>(arr: T[]) => arr[Math.floor(Math.random() * arr.length)];

/** Particles, shockwave rings, floating score popups and screen shake. World coordinates. */
export class Fx {
  private particles: Particle[] = [];
  private rings: Ring[] = [];
  private popups: Popup[] = [];
  private shakeAmp = 0;
  shake: Vec = { x: 0, y: 0 };

  burst(
    kind: Kind,
    at: Vec,
    count: number,
    colors: string[],
    o: { speed?: number; size?: number; life?: number; dir?: Vec; spread?: number; gravity?: number } = {},
  ): void {
    const speed = o.speed ?? 5;
    const size = o.size ?? 0.15;
    const life = o.life ?? 1;
    for (let i = 0; i < count; i++) {
      let a = rand(0, Math.PI * 2);
      if (o.dir) a = Math.atan2(o.dir.y, o.dir.x) + rand(-1, 1) * (o.spread ?? 0.8);
      const v = speed * rand(0.3, 1);
      const l = life * rand(0.6, 1.2);
      this.particles.push({
        kind,
        x: at.x + rand(-0.1, 0.1),
        y: at.y + rand(-0.1, 0.1),
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v + (kind === "smoke" ? 0.6 : 0),
        rot: rand(0, Math.PI * 2),
        vr: rand(-12, 12),
        size: size * rand(0.5, 1.3),
        life: l,
        maxLife: l,
        color: pick(colors),
        gravity: o.gravity ?? (kind === "smoke" || kind === "spark" ? 0 : 12),
      });
    }
  }

  ring(at: Vec, maxR: number, color: string, life = 0.5): void {
    this.rings.push({ x: at.x, y: at.y, r: 0, maxR, life, maxLife: life, color });
  }

  popup(text: string, at: Vec, color = "#fff", size = 0.7): void {
    this.popups.push({ text, x: at.x, y: at.y, life: 1.4, color, size });
  }

  addShake(amount: number): void {
    this.shakeAmp = Math.min(30, this.shakeAmp + amount);
  }

  /** Confetti from the top of the screen. */
  confetti(viewW: number, top: number, left = 0): void {
    const colors = ["#ffd166", "#ef476f", "#06d6a0", "#4cc9f0", "#c77dff", "#fff"];
    for (let i = 0; i < 160; i++) {
      const l = rand(2.5, 4.5);
      this.particles.push({
        kind: "confetti",
        x: left + rand(0, viewW),
        y: top + rand(0, 3),
        vx: rand(-1.5, 1.5),
        vy: rand(-2, 1),
        rot: rand(0, 6),
        vr: rand(-8, 8),
        size: rand(0.12, 0.22),
        life: l,
        maxLife: l,
        color: pick(colors),
        gravity: 2.5,
      });
    }
  }

  update(dt: number): void {
    for (const p of this.particles) {
      p.life -= dt;
      p.vy -= p.gravity * dt;
      const drag = p.kind === "smoke" ? 2 : p.kind === "confetti" ? 1.2 : p.kind === "spark" ? 3 : 0.3;
      p.vx *= Math.exp(-drag * dt);
      p.vy *= Math.exp(-drag * dt);
      if (p.kind === "confetti") p.vx += Math.sin(p.life * 5 + p.rot) * 3 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      // chips bounce off the ground and come to rest
      if (p.y < 0.03 && p.kind !== "smoke" && p.kind !== "spark") {
        p.y = 0.03;
        p.vy = Math.abs(p.vy) * 0.3;
        p.vx *= 0.6;
        p.vr *= 0.5;
      }
    }
    this.particles = this.particles.filter((p) => p.life > 0);
    for (const r of this.rings) {
      r.life -= dt;
      const t = 1 - r.life / r.maxLife;
      r.r = r.maxR * (1 - Math.pow(1 - t, 3));
    }
    this.rings = this.rings.filter((r) => r.life > 0);
    for (const p of this.popups) {
      p.life -= dt;
      p.y += dt * 1.2;
    }
    this.popups = this.popups.filter((p) => p.life > 0);

    this.shakeAmp *= Math.exp(-dt * 9);
    if (this.shakeAmp < 0.3) this.shakeAmp = 0;
    this.shake = { x: rand(-1, 1) * this.shakeAmp, y: rand(-1, 1) * this.shakeAmp };
  }

  /** Draws in world coordinates (the world transform must be set). */
  draw(ctx: CanvasRenderingContext2D): void {
    for (const p of this.particles) {
      const a = Math.min(1, p.life / (p.maxLife * 0.4));
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      if (p.kind === "smoke") {
        const r = p.size * (1 + (1 - p.life / p.maxLife) * 2.5);
        ctx.globalAlpha = a * 0.35;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === "spark") {
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = a;
        ctx.fillStyle = p.color;
        const len = Math.min(0.6, Math.hypot(p.vx, p.vy) * 0.04 + p.size);
        ctx.rotate(Math.atan2(p.vy, p.vx) - p.rot);
        ctx.fillRect(-len, -p.size / 4, len * 2, p.size / 2);
      } else if (p.kind === "shard") {
        ctx.globalAlpha = a;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.moveTo(0, p.size);
        ctx.lineTo(p.size * 0.6, -p.size * 0.7);
        ctx.lineTo(-p.size * 0.6, -p.size * 0.5);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = a * 0.8;
        ctx.strokeStyle = "rgba(255,255,255,0.8)";
        ctx.lineWidth = 0.02;
        ctx.stroke();
      } else if (p.kind === "confetti") {
        ctx.globalAlpha = a;
        ctx.fillStyle = p.color;
        ctx.scale(1, Math.cos(p.rot * 1.7));
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      } else {
        ctx.globalAlpha = a;
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 3, p.size, (p.size * 2) / 3);
      }
      ctx.restore();
    }

    for (const r of this.rings) {
      const a = r.life / r.maxLife;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = a;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 0.15 * a + 0.02;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  /** Score popups are drawn in screen space (text scaled by a world transform renders blurry). */
  drawPopups(ctx: CanvasRenderingContext2D, toScreen: (p: Vec) => Vec, pxPerM: number): void {
    for (const p of this.popups) {
      const t = 1 - p.life / 1.4;
      const scale = t < 0.15 ? 0.5 + (t / 0.15) * 0.7 : 1.2 - Math.min(0.2, (t - 0.15) * 0.8);
      const at = toScreen(p);
      const size = p.size * pxPerM * scale;
      ctx.save();
      ctx.globalAlpha = Math.min(1, p.life / 0.4);
      ctx.font = `800 ${size}px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      ctx.lineWidth = size * 0.16;
      ctx.strokeStyle = "rgba(20,10,40,0.85)";
      ctx.strokeText(p.text, at.x, at.y);
      ctx.fillStyle = p.color;
      ctx.fillText(p.text, at.x, at.y);
      ctx.restore();
    }
  }
}
