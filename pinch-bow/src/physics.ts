import { Box, Circle, Edge, Polygon, World, type Body } from "planck";
import type { Vec } from "./view";

export type Material = "wood" | "stone" | "glass";

export const MATERIALS: Record<
  Material,
  { density: number; friction: number; restitution: number; hp: number; score: number }
> = {
  wood: { density: 0.7, friction: 0.7, restitution: 0.05, hp: 9, score: 100 },
  stone: { density: 2.2, friction: 0.85, restitution: 0.02, hp: 24, score: 200 },
  glass: { density: 0.5, friction: 0.3, restitution: 0.1, hp: 3.5, score: 50 },
};

export const GRAVITY = 10;
export const SHOT_RADIUS = 0.32;
export const GEM_RADIUS = 0.48;
const GEM_HP = 3;
/** Contact impulses below this are resting contact, not hits. */
const MIN_HIT_IMPULSE = 1.1;

export interface BlockData {
  kind: "block";
  mat: Material;
  w: number;
  h: number;
  hp: number;
  maxHp: number;
  /** Seed for per-block decoration (grain, cracks). */
  seed: number;
  /** Brightness flash after a hit, 1 → 0. */
  flash: number;
}

export interface GemData {
  kind: "gem";
  hp: number;
  hue: number;
  flash: number;
  phase: number;
}

export interface ShotData {
  kind: "shot";
  born: number;
  /** For how long (s) it has been nearly still. */
  still: number;
  trail: Vec[];
  /** Fading out after it stopped, 1 → 0. */
  fade: number;
  hitSomething: boolean;
}

export type BodyData = BlockData | GemData | ShotData | { kind: "ground" };

export interface Hit {
  body: Body;
  other: Body;
  impulse: number;
  at: Vec;
}

export const dataOf = (b: Body) => b.getUserData() as BodyData;

/** Gem hexagon (flat top and bottom), local coordinates. */
export const GEM_VERTS: Vec[] = Array.from({ length: 6 }, (_, i) => ({
  x: GEM_RADIUS * Math.cos((i * Math.PI) / 3),
  y: GEM_RADIUS * Math.sin((i * Math.PI) / 3),
}));
export const GEM_HALF_H = GEM_RADIUS * Math.sin(Math.PI / 3);

export class Physics {
  world = new World({ gravity: { x: 0, y: -GRAVITY } });
  /** Hits collected during the last step; processed by the game after it. */
  hits: Hit[] = [];
  /** Hits do not damage anything while the level settles. */
  armed = false;

  constructor() {
    const ground = this.world.createBody({ type: "static", userData: { kind: "ground" } });
    ground.createFixture(new Edge({ x: -60, y: 0 }, { x: 200, y: 0 }), { friction: 0.9 });
    this.world.on("post-solve", (contact, impulse) => {
      if (!this.armed) return;
      const total = impulse.normalImpulses.reduce((a, b) => a + b, 0);
      if (total < MIN_HIT_IMPULSE) return;
      const a = contact.getFixtureA().getBody();
      const b = contact.getFixtureB().getBody();
      const p = contact.getWorldManifold(null)?.points[0] ?? a.getPosition();
      const at = { x: p.x, y: p.y };
      this.hits.push({ body: a, other: b, impulse: total, at }, { body: b, other: a, impulse: total, at });
    });
  }

  step(dt: number): void {
    this.world.step(dt, 8, 3);
  }

  bodies(): Body[] {
    const out: Body[] = [];
    for (let b = this.world.getBodyList(); b; b = b.getNext()) out.push(b);
    return out;
  }

  /** Removes everything except the ground. */
  clear(): void {
    for (const b of this.bodies()) if (dataOf(b).kind !== "ground") this.world.destroyBody(b);
    this.hits = [];
  }

  addBlock(mat: Material, x: number, y: number, w: number, h: number, angle = 0): Body {
    const m = MATERIALS[mat];
    const data: BlockData = {
      kind: "block",
      mat,
      w,
      h,
      hp: m.hp * (0.6 + 0.4 * Math.sqrt((w * h) / 1.2)),
      maxHp: 0,
      seed: Math.random() * 1000,
      flash: 0,
    };
    data.maxHp = data.hp;
    const body = this.world.createDynamicBody({ position: { x, y }, angle, userData: data });
    body.createFixture(new Box(w / 2, h / 2), {
      density: m.density,
      friction: m.friction,
      restitution: m.restitution,
    });
    return body;
  }

  addGem(x: number, y: number, hue: number): Body {
    const data: GemData = { kind: "gem", hp: GEM_HP, hue, flash: 0, phase: Math.random() * 6 };
    const body = this.world.createDynamicBody({ position: { x, y }, userData: data });
    body.createFixture(new Polygon(GEM_VERTS), { density: 0.8, friction: 0.6, restitution: 0.1 });
    return body;
  }

  addShot(at: Vec, vel: Vec): Body {
    const data: ShotData = { kind: "shot", born: performance.now(), still: 0, trail: [], fade: 1, hitSomething: false };
    const body = this.world.createDynamicBody({
      position: at,
      linearVelocity: vel,
      bullet: true,
      angularDamping: 1.5,
      userData: data,
    });
    body.createFixture(new Circle(SHOT_RADIUS), { density: 4, friction: 0.6, restitution: 0.25 });
    return body;
  }
}
