import type { Body } from "planck";
import { Background } from "./background";
import { Bow, drawElastic, drawOrb } from "./bow";
import { Fx } from "./fx";
import { LEVELS, buildLevel } from "./levels";
import {
  GEM_VERTS,
  GRAVITY,
  MATERIALS,
  Physics,
  SHOT_RADIUS,
  dataOf,
  type BlockData,
  type GemData,
  type ShotData,
} from "./physics";
import type { Sfx } from "./audio";
import { WORLD_H, type Vec, type View } from "./view";

/** Max launch speed at full draw, m/s. */
const V_MAX = 19;
/** Draws shorter than this (m) are cancelled instead of shot. */
const MIN_SHOT_DRAW = 0.4;
/** The pinch must start this close (m) to the string to grab it. */
const GRAB_RADIUS = 1.3;
/** Shortest bowstring (m) accepted when stretching a new one. */
const MIN_STRING = 1.5;
/** The bow is as long as the stretched string, within these limits (m). */
const BOW_MIN_LEN = 2.5;
const BOW_MAX_LEN = 10;
/** Bow length with the normal V_MAX; longer bows shoot harder, shorter ones weaker. */
const BOW_REF_LEN = 5.5;
/** Bow center x range as a fraction of the view width. */
const BOW_X_MAX_FRAC = 0.3;
const FORM_TIME = 0.55;
const APPEAR_TIME = 0.8;
const RELOAD_TIME = 0.7;
/**
 * A release is confirmed only after the fingers stay open for a while (debouncing), and the pinch
 * point drifts while they open. The shot is taken from where the string was this long (s) before.
 */
const RELEASE_LOOKBACK = 0.2;
/** Structures settle this long (s) before hits start breaking things. */
const ARM_DELAY = 1.2;
const FIXED_DT = 1 / 60;
const GEM_SCORE = 1000;
const SHOT_BONUS = 500;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpV = (a: Vec, b: Vec, t: number): Vec => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) });
const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);
/** Overshooting ease for the string snapping into place. */
const easeOutElastic = (t: number) =>
  t >= 1 ? 1 : 1 - Math.pow(2, -9 * t) * Math.cos(t * Math.PI * 3.2);
/** Deterministic pseudo-random in 0..1 for decorations. */
const hash = (n: number) => {
  const s = Math.sin(n * 127.1) * 43758.5453;
  return s - Math.floor(s);
};

function distToSegment(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy || 1;
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1);
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

/** One input pointer: a tracked hand or the mouse. Positions in world meters. */
export interface Pointer {
  key: string;
  isMouse: boolean;
  visible: boolean;
  pinched: boolean;
  closeness: number;
  pos: Vec;
  tips: Vec[];
}

export interface GameUi {
  level(index: number, name: string): void;
  score(value: number): void;
  shots(left: number, total: number): void;
  banner(title: string, sub?: string): void;
  hint(text: string): void;
  /** Current step of the how-to-play legend. */
  step(step: Step): void;
}

export type Step = "build" | "grab" | "aim" | "wait";

interface Build {
  /** Pointer keys holding each end; null means the end is fixed (mouse drag start). */
  keyA: string;
  keyB: string | null;
  a: Vec;
  b: Vec;
}

interface Forming {
  from: [Vec, Vec];
  bow: Bow;
  t: number;
}

export class Game {
  readonly physics = new Physics();
  readonly fx = new Fx();
  private bg: Background;
  private time = 0;
  private acc = 0;
  private slowmo = 0;

  bow: Bow | null = null;
  private oldBow: Bow | null = null;
  private build: Build | null = null;
  private forming: Forming | null = null;

  private grabKey: string | null = null;
  private loaded = false;
  private loadAnim = 1;
  private reloadAt = 0;
  private lastCreak = 0;
  private lastLaunch = -10;
  /** Recent hold points while aiming, for RELEASE_LOOKBACK. */
  private holdHistory: { t: number; p: Vec }[] = [];
  private prevPinched = new Map<string, boolean>();
  private pointers: Pointer[] = [];

  private levelIndex = 0;
  private levelState: "playing" | "won" | "lost" = "playing";
  private stateAt = 0;
  private armAt = 0;
  private gemsLeft = 0;
  private shotsLeft = 0;
  private score = 0;
  private hintText = "";
  private stepShown: Step | null = null;

  constructor(
    private view: View,
    private sfx: Sfx,
    private ui: GameUi,
  ) {
    this.bg = new Background(view);
  }

  resize(): void {
    this.bg.resize();
  }

  start(): void {
    this.loadLevel(0);
  }

  // ---------- Levels ----------

  loadLevel(index: number): void {
    this.levelIndex = (index + LEVELS.length) % LEVELS.length;
    const level = LEVELS[this.levelIndex];
    this.physics.clear();
    this.physics.armed = false;
    this.gemsLeft = buildLevel(this.physics, level, this.view.fieldW);
    this.shotsLeft = level.shots;
    this.levelState = "playing";
    this.armAt = this.time + ARM_DELAY;
    this.loaded = false;
    this.grabKey = null;
    if (this.bow) this.bow.hold = null;
    this.reloadAt = this.time + 0.5;
    this.ui.level(this.levelIndex, level.name);
    this.ui.shots(this.shotsLeft, level.shots);
    this.ui.score(this.score);
    this.ui.banner(`Level ${this.levelIndex + 1}`, level.name);
  }

  restartLevel(): void {
    this.loadLevel(this.levelIndex);
  }

  nextLevel(): void {
    this.loadLevel(this.levelIndex + 1);
  }

  /** Removes the bow; the next two-hand pinch stretches a new one. */
  resetBow(): void {
    if (this.bow) this.poof(this.bow);
    this.bow = null;
    this.grabKey = null;
    this.loaded = false;
  }

  // ---------- Update ----------

  update(dt: number, pointers: Pointer[]): void {
    this.time += dt;
    this.pointers = pointers;
    const pressed = new Set<string>();
    for (const p of pointers) {
      if (p.pinched && !this.prevPinched.get(p.key)) pressed.add(p.key);
    }
    this.prevPinched = new Map(pointers.map((p) => [p.key, p.pinched]));

    this.updateBuild(pointers, pressed);
    this.updateForming(dt);
    this.updateAim(pointers, pressed, dt);
    this.updateLevel();

    // physics with a fixed step; slow motion after the last crystal
    if (this.slowmo > 0) this.slowmo -= dt;
    const scale = this.slowmo > 0 ? 0.3 : 1;
    this.physics.armed = this.time >= this.armAt;
    this.acc += Math.min(dt, 0.1) * scale;
    let steps = 0;
    while (this.acc >= FIXED_DT && steps < 4) {
      this.physics.step(FIXED_DT);
      this.processHits();
      this.acc -= FIXED_DT;
      steps++;
    }
    this.updateBodies(dt * scale);
    this.bow?.update(dt);
    this.fx.update(dt * scale);
    this.updateHint();
  }

  private pointer(key: string | null): Pointer | undefined {
    return key ? this.pointers.find((p) => p.key === key) : undefined;
  }

  /** Stretching a new string with two pinches (or a mouse drag). */
  private updateBuild(pointers: Pointer[], pressed: Set<string>): void {
    if (this.forming) return;
    if (!this.build) {
      if (this.grabKey) return;
      const hands = pointers.filter((p) => p.pinched && !p.isMouse);
      // Two hands pinched, at least one just now (so holding a pinch on the string does not count).
      if (hands.length >= 2 && (pressed.has(hands[0].key) || pressed.has(hands[1].key) || !this.bow)) {
        this.build = { keyA: hands[0].key, keyB: hands[1].key, a: hands[0].pos, b: hands[1].pos };
      } else {
        const mouse = pointers.find((p) => p.isMouse && pressed.has(p.key));
        if (mouse && !this.bow) {
          this.build = { keyA: mouse.key, keyB: null, a: mouse.pos, b: mouse.pos };
        }
      }
      if (this.build && this.bow) {
        // rebuilding: the old bow stays until the new string is placed
        this.oldBow = this.bow;
        this.bow = null;
        this.loaded = false;
      }
      if (!this.build) return;
    }

    const b = this.build;
    const pa = this.pointer(b.keyA);
    const pb = b.keyB ? this.pointer(b.keyB) : undefined;
    const holding = !!pa?.pinched && (b.keyB === null || !!pb?.pinched);
    if (holding) {
      b.b = pa!.pos;
      if (pb) b.a = pb.pos;
      return;
    }
    this.build = null;
    if (dist(b.a, b.b) < MIN_STRING) {
      // too short: cancel, keep the old bow if there was one
      this.bow = this.oldBow;
      this.oldBow = null;
      if (this.bow) this.reloadAt = this.time;
      return;
    }
    this.finishString(b.a, b.b);
  }

  /** Turns the stretched elastic into a vertical bowstring in the allowed zone. */
  private finishString(a: Vec, b: Vec): void {
    const vw = this.view.fieldW;
    const len = clamp(dist(a, b), BOW_MIN_LEN, BOW_MAX_LEN);
    const x = clamp((a.x + b.x) / 2, 2.2, Math.max(2.5, vw * BOW_X_MAX_FRAC));
    const mid = clamp((a.y + b.y) / 2, 1.3 + len / 2, WORLD_H - 0.8 - len / 2);
    const [top, bot] = a.y > b.y ? [a, b] : [b, a];
    this.forming = { from: [top, bot], bow: new Bow(x, mid - len / 2, mid + len / 2), t: 0 };
    if (this.oldBow) this.poof(this.oldBow);
    this.oldBow = null;
    this.sfx.twang(0.3);
  }

  private updateForming(dt: number): void {
    const f = this.forming;
    if (f) {
      f.t += dt / FORM_TIME;
      if (f.t >= 1) {
        this.bow = f.bow;
        this.forming = null;
        this.sfx.shimmer();
        const n = this.bow.nock();
        this.fx.ring(n, this.bow.len * 0.7, "rgba(255,210,140,0.9)", 0.7);
        this.fx.burst("spark", n, 30, ["#ffe7a8", "#ffd166", "#fff"], { speed: 7, size: 0.08, life: 0.6 });
        this.reloadAt = this.time + APPEAR_TIME;
      }
    }
    if (this.bow && this.bow.appear < 1) {
      this.bow.appear = Math.min(1, this.bow.appear + dt / APPEAR_TIME);
    }
  }

  /** Grabbing, pulling and releasing the string. */
  private updateAim(pointers: Pointer[], pressed: Set<string>, dt: number): void {
    const bow = this.bow;
    if (!bow) return;
    if (
      !this.loaded &&
      this.shotsLeft > 0 &&
      this.levelState === "playing" &&
      bow.appear >= 1 &&
      this.time >= this.reloadAt
    ) {
      this.loaded = true;
      this.loadAnim = 0;
      this.sfx.pop();
    }
    this.loadAnim = Math.min(1, this.loadAnim + dt / 0.35);

    const rest = { x: bow.x, y: bow.mid };
    if (!this.grabKey && this.loaded && !this.build) {
      const { top, bot } = bow.tips();
      const grabber = pointers.find(
        (p) => pressed.has(p.key) && distToSegment(p.pos, top, bot) < Math.max(GRAB_RADIUS, bow.len * 0.2),
      );
      if (grabber) {
        this.grabKey = grabber.key;
        this.holdHistory = [];
        bow.hold = bow.nock();
        this.sfx.creak(0.2);
      }
    }

    if (this.grabKey) {
      const p = this.pointer(this.grabKey);
      if (!p || !p.pinched) {
        this.release();
      } else {
        let dx = Math.min(0, p.pos.x - rest.x);
        let dy = p.pos.y - rest.y;
        const l = Math.hypot(dx, dy);
        if (l > bow.maxDraw) {
          dx *= bow.maxDraw / l;
          dy *= bow.maxDraw / l;
        }
        const target = { x: rest.x + dx, y: rest.y + dy };
        bow.hold = lerpV(bow.hold ?? target, target, 1 - Math.exp(-dt * 30));
        const draw = clamp(dist(bow.hold, rest) / bow.maxDraw, 0, 1);
        if (Math.abs(draw - this.lastCreak) > 0.12) {
          this.lastCreak = draw;
          this.sfx.creak(draw);
        }
        bow.draw = draw;
        this.holdHistory.push({ t: this.time, p: bow.hold });
        while (this.holdHistory.length > 2 && this.holdHistory[1].t < this.time - RELEASE_LOOKBACK) {
          this.holdHistory.shift();
        }
      }
    } else if (!bow.hold) {
      bow.draw *= Math.exp(-dt * 25);
    }
  }

  /** Launch velocity for the current draw. */
  private launchVelocity(bow: Bow): Vec {
    const rest = { x: bow.x, y: bow.mid };
    const hold = bow.hold ?? rest;
    const d = { x: rest.x - hold.x, y: rest.y - hold.y };
    const l = Math.hypot(d.x, d.y) || 1;
    const power = clamp(Math.sqrt(bow.len / BOW_REF_LEN), 0.8, 1.25);
    const speed = V_MAX * power * clamp(l / bow.maxDraw, 0, 1);
    return { x: (d.x / l) * speed, y: (d.y / l) * speed };
  }

  private release(): void {
    const bow = this.bow!;
    // hands only: the mouse releases exactly where it is
    const fromHand = this.grabKey !== "mouse" && this.holdHistory.length > 0;
    if (fromHand && bow.hold) {
      bow.hold = this.holdHistory[0].p;
      bow.draw = clamp(dist(bow.hold, { x: bow.x, y: bow.mid }) / bow.maxDraw, 0, 1);
    }
    this.holdHistory = [];
    const hold = bow.hold;
    this.grabKey = null;
    this.lastCreak = 0;
    if (!hold) return;
    const drawn = dist(hold, { x: bow.x, y: bow.mid });
    if (drawn < MIN_SHOT_DRAW) {
      bow.hold = null;
      return;
    }
    const v = this.launchVelocity(bow);
    this.physics.addShot(hold, v);
    bow.twang(bow.draw);
    this.sfx.twang(bow.draw);
    this.fx.burst("spark", hold, 14, ["#ffe7a8", "#ffb347"], {
      speed: 6,
      size: 0.07,
      life: 0.4,
      dir: v,
      spread: 0.5,
    });
    bow.hold = null;
    this.loaded = false;
    this.shotsLeft--;
    this.lastLaunch = this.time;
    this.reloadAt = this.time + RELOAD_TIME;
    this.ui.shots(this.shotsLeft, LEVELS[this.levelIndex].shots);
  }

  private updateLevel(): void {
    if (this.levelState === "playing") {
      if (this.gemsLeft <= 0) {
        this.levelState = "won";
        this.stateAt = this.time;
        this.slowmo = 1.1;
        this.loaded = false;
        this.grabKey = null;
        if (this.bow) this.bow.hold = null;
        this.sfx.win();
        this.fx.confetti(this.view.viewW, WORLD_H, -this.view.x0);
        const bonus = this.shotsLeft * SHOT_BONUS;
        this.score += bonus;
        this.ui.score(this.score);
        const last = this.levelIndex === LEVELS.length - 1;
        this.ui.banner(
          last ? "All levels cleared!" : "Level cleared!",
          bonus ? `+${bonus} for unused shots` : "",
        );
        return;
      }
      const liveShots = this.physics.bodies().some((b) => dataOf(b).kind === "shot");
      if (
        this.shotsLeft <= 0 &&
        !this.grabKey &&
        !liveShots &&
        this.time - this.lastLaunch > 2
      ) {
        this.levelState = "lost";
        this.stateAt = this.time;
        this.sfx.lose();
        this.ui.banner("Out of shots", "Trying again…");
      }
    } else if (this.time - this.stateAt > (this.levelState === "won" ? 3.8 : 2.6)) {
      if (this.levelState === "won") {
        if (this.levelIndex === LEVELS.length - 1) this.score = 0;
        this.nextLevel();
      } else {
        this.restartLevel();
      }
    }
  }

  private updateHint(): void {
    const hasHands = this.pointers.some((p) => !p.isMouse && p.visible);
    let text: string;
    if (this.build || this.forming) {
      text = "Release to place the bowstring";
    } else if (!this.bow) {
      text = hasHands
        ? "Pinch thumb and index on both hands and pull them apart to stretch a bowstring"
        : "Show both hands to the camera, pinch and pull them apart to stretch a bowstring · or drag with the mouse";
    } else if (this.grabKey) {
      text = "Aim… open the pinch to shoot";
    } else if (this.loaded) {
      text = "Pinch the string with one hand, pull back and let go · pinch with both hands for a new bow";
    } else {
      text = "";
    }
    if (text !== this.hintText) {
      this.hintText = text;
      this.ui.hint(text);
    }
    const step: Step =
      this.build || this.forming || !this.bow ? "build" : this.grabKey ? "aim" : this.loaded ? "grab" : "wait";
    if (step !== this.stepShown) {
      this.stepShown = step;
      this.ui.step(step);
    }
  }

  // ---------- Hits and bodies ----------

  private processHits(): void {
    const hits = this.physics.hits;
    this.physics.hits = [];
    const dead = new Set<Body>();
    for (const h of hits) {
      if (dead.has(h.body)) continue;
      const d = dataOf(h.body);
      const otherKind = dataOf(h.other).kind;
      if (d.kind === "block") {
        d.hp -= h.impulse;
        d.flash = 1;
        this.sfx.hit(d.mat, h.impulse / 14);
        if (h.impulse > 3) {
          const colors = this.matColors(d.mat);
          this.fx.burst(d.mat === "glass" ? "shard" : "chip", h.at, Math.min(8, Math.floor(h.impulse / 3)), colors, {
            speed: 3,
            size: 0.1,
            life: 0.8,
          });
        }
        if (h.impulse > 8) this.fx.addShake(h.impulse * 0.4 * this.view.dpr);
        if (d.hp <= 0) {
          dead.add(h.body);
          this.breakBlock(h.body, d);
        }
      } else if (d.kind === "gem") {
        d.hp -= h.impulse;
        d.flash = 1;
        this.sfx.hit("gem", h.impulse / 6);
        if (d.hp <= 0) {
          dead.add(h.body);
          this.breakGem(h.body, d);
        }
      } else if (d.kind === "shot") {
        d.hitSomething = true;
        if (otherKind === "ground" && h.impulse > 4) {
          this.sfx.hit("ground", h.impulse / 20);
          this.fx.burst("smoke", h.at, 4, ["#c9a88a", "#a58a70"], { speed: 1.5, size: 0.25, life: 0.8 });
        }
      }
    }
    for (const b of dead) this.physics.world.destroyBody(b);
  }

  private matColors(mat: BlockData["mat"]): string[] {
    if (mat === "wood") return ["#8a5a2b", "#c98b4a", "#6b3f1c", "#e0b27a"];
    if (mat === "stone") return ["#9a9cab", "#6f7182", "#c4c6d2", "#555766"];
    return ["rgba(190,235,255,0.9)", "rgba(140,200,255,0.8)", "rgba(255,255,255,0.9)"];
  }

  private breakBlock(body: Body, d: BlockData): void {
    const at = body.getPosition();
    const p = { x: at.x, y: at.y };
    const area = d.w * d.h;
    this.fx.burst(d.mat === "glass" ? "shard" : "chip", p, Math.round(10 + area * 14), this.matColors(d.mat), {
      speed: 5,
      size: d.mat === "glass" ? 0.22 : 0.16,
      life: 1.3,
    });
    if (d.mat === "glass") this.fx.burst("spark", p, 12, ["#e8f8ff", "#a8e0ff"], { speed: 6, size: 0.06, life: 0.5 });
    else this.fx.burst("smoke", p, 6, d.mat === "wood" ? ["#b08a66", "#8c6a4c"] : ["#a0a2ae", "#7c7e8a"], { speed: 1.5, size: 0.35, life: 1 });
    this.sfx.breakBlock(d.mat);
    const pts = MATERIALS[d.mat].score;
    this.addScore(pts, p, "#ffe9b0", 0.55);
    this.fx.addShake(6 * this.view.dpr);
  }

  private breakGem(body: Body, d: GemData): void {
    const at = body.getPosition();
    const p = { x: at.x, y: at.y };
    const c = (l: number) => `hsl(${d.hue} 90% ${l}%)`;
    this.fx.burst("shard", p, 28, [c(60), c(75), c(85), "#fff"], { speed: 8, size: 0.22, life: 1.5 });
    this.fx.burst("spark", p, 36, [c(80), "#fff"], { speed: 11, size: 0.08, life: 0.7 });
    this.fx.ring(p, 2.4, c(75), 0.6);
    this.fx.ring(p, 1.4, "#fff", 0.4);
    this.fx.addShake(12 * this.view.dpr);
    this.sfx.shatter();
    this.gemsLeft--;
    this.addScore(GEM_SCORE, { x: p.x, y: p.y + 0.6 }, c(80), 0.9);
  }

  private addScore(pts: number, at: Vec, color: string, size: number): void {
    if (this.levelState !== "playing") return;
    this.score += pts;
    this.ui.score(this.score);
    this.fx.popup(`+${pts}`, at, color, size);
  }

  /** Trails, fading of stopped shots, removal of bodies that left the world. */
  private updateBodies(dt: number): void {
    const vw = this.view.fieldW;
    const left = -this.view.x0 - 3;
    const right = vw + this.view.x0 + 3;
    for (const b of this.physics.bodies()) {
      const d = dataOf(b);
      const p = b.getPosition();
      const out = p.x < left || p.x > right || p.y < -3;
      if (d.kind === "shot") {
        d.trail.push({ x: p.x, y: p.y });
        if (d.trail.length > 22) d.trail.shift();
        const speed = b.getLinearVelocity().length();
        d.still = speed < 0.5 ? d.still + dt : 0;
        const age = (performance.now() - d.born) / 1000;
        if (d.still > 0.8 || age > 10 || out) d.fade -= dt * 2.5;
        if (speed > 6 && Math.random() < 0.5) {
          this.fx.burst("spark", { x: p.x, y: p.y }, 1, ["#ffd166", "#ff9f43"], { speed: 1, size: 0.07, life: 0.4 });
        }
        if (d.fade <= 0) {
          this.fx.burst("smoke", { x: p.x, y: p.y }, 6, ["#ffd9a8", "#d8b090"], { speed: 1.2, size: 0.25, life: 0.8 });
          this.physics.world.destroyBody(b);
        }
      } else if (d.kind === "block") {
        d.flash = Math.max(0, d.flash - dt * 5);
        if (out) this.physics.world.destroyBody(b);
      } else if (d.kind === "gem") {
        d.flash = Math.max(0, d.flash - dt * 5);
        if (out) {
          this.physics.world.destroyBody(b);
          this.gemsLeft--;
          this.addScore(GEM_SCORE, { x: clamp(p.x, 1, vw - 1), y: Math.max(1, p.y) }, "#fff", 0.9);
          this.sfx.shatter();
        }
      }
    }
  }

  private poof(bow: Bow): void {
    const n = { x: bow.x + bow.len * 0.15, y: bow.mid };
    this.fx.burst("smoke", n, 14, ["#e8d6c0", "#b9a48c"], { speed: 2.5, size: 0.4, life: 1 });
    this.fx.burst("chip", n, 16, ["#8a5a2b", "#c98b4a"], { speed: 5, size: 0.14, life: 1 });
  }

  // ---------- Rendering ----------

  /** Draws the scene on ctx and the finger indicators on the overlay pctx (above the HTML panels). */
  render(ctx: CanvasRenderingContext2D, pctx: CanvasRenderingContext2D, dt: number): void {
    const t = this.time;
    this.bg.draw(ctx, t, dt);
    this.view.applyWorld(ctx, this.fx.shake);

    const bow = this.bow;
    const shownBow = bow ?? this.oldBow;
    if (shownBow) this.drawBowShadow(ctx, shownBow);

    for (const b of this.physics.bodies()) {
      const d = dataOf(b);
      if (d.kind === "block") this.drawBlock(ctx, b, d);
      else if (d.kind === "gem") this.drawGem(ctx, b, d, t);
    }

    if (this.oldBow) {
      ctx.save();
      ctx.globalAlpha = 0.35;
      this.oldBow.drawLimb(ctx, t);
      this.oldBow.drawString(ctx, t);
      ctx.restore();
    }
    if (bow) {
      bow.drawLimb(ctx, t);
      if (this.grabKey) this.drawTrajectory(ctx, bow, t);
      bow.drawString(ctx, t);
      if (this.loaded) this.drawLoaded(ctx, bow, t);
    }

    for (const b of this.physics.bodies()) {
      const d = dataOf(b);
      if (d.kind === "shot") this.drawShot(ctx, b, d, t);
    }

    if (this.build) drawElastic(ctx, this.build.a, this.build.b, t, dist(this.build.a, this.build.b) >= MIN_STRING);
    if (this.forming) {
      const f = this.forming;
      const e = easeOutElastic(f.t);
      const { top, bot } = f.bow.tips();
      drawElastic(ctx, lerpV(f.from[0], top, e), lerpV(f.from[1], bot, e), t, true);
    }

    this.fx.draw(ctx);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.fx.drawPopups(ctx, (p) => this.view.toScreen(p), this.view.s);
    pctx.setTransform(1, 0, 0, 1, 0, 0);
    pctx.clearRect(0, 0, pctx.canvas.width, pctx.canvas.height);
    this.drawPointers(pctx, t);
  }

  private drawBowShadow(ctx: CanvasRenderingContext2D, bow: Bow): void {
    const cx = bow.x + bow.len * 0.15;
    const w = bow.len * 0.35 * clamp(1.4 - bow.yBot / 6, 0.3, 1);
    const g = ctx.createRadialGradient(cx, 0, 0, cx, 0, w);
    g.addColorStop(0, "rgba(0,0,0,0.35)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.save();
    ctx.translate(cx, 0.02);
    ctx.scale(1, 0.18);
    ctx.translate(-cx, 0);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, 0, w, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawLoaded(ctx: CanvasRenderingContext2D, bow: Bow, t: number): void {
    const p = bow.hold ?? bow.nock();
    const pop = this.loadAnim < 1 ? easeOutElastic(this.loadAnim) : 1;
    const r = SHOT_RADIUS * pop;
    if (!this.grabKey) {
      // inviting pulse around the arrow
      const k = (t * 1.2) % 1;
      ctx.save();
      ctx.strokeStyle = `rgba(255,230,170,${0.6 * (1 - k)})`;
      ctx.lineWidth = 0.05;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * (1.4 + k * 2.2), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    const look = this.grabKey ? this.launchVelocity(bow) : { x: 1, y: 0.1 };
    drawOrb(ctx, p, r, t, look);
  }

  private drawTrajectory(ctx: CanvasRenderingContext2D, bow: Bow, t: number): void {
    if (!bow.hold || bow.draw < 0.05) return;
    const v = this.launchVelocity(bow);
    const p0 = bow.hold;
    const phase = (t * 2.5) % 1;
    ctx.save();
    for (let i = 0; i < 26; i++) {
      const tt = (i + phase) * 0.07;
      const x = p0.x + v.x * tt;
      const y = p0.y + v.y * tt - 0.5 * GRAVITY * tt * tt;
      if (y < 0 || x > this.view.fieldW + this.view.x0) break;
      const a = (1 - i / 26) * bow.draw;
      ctx.fillStyle = `rgba(255,240,200,${a})`;
      ctx.beginPath();
      ctx.arc(x, y, 0.09 - i * 0.002, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawShot(ctx: CanvasRenderingContext2D, b: Body, d: ShotData, t: number): void {
    const tr = d.trail;
    if (tr.length > 1) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";
      for (let i = 1; i < tr.length; i++) {
        const k = i / tr.length;
        ctx.strokeStyle = `rgba(255,${150 + k * 80},80,${k * 0.5 * d.fade})`;
        ctx.lineWidth = SHOT_RADIUS * 1.6 * k;
        ctx.beginPath();
        ctx.moveTo(tr[i - 1].x, tr[i - 1].y);
        ctx.lineTo(tr[i].x, tr[i].y);
        ctx.stroke();
      }
      ctx.restore();
    }
    const p = b.getPosition();
    const v = b.getLinearVelocity();
    drawOrb(ctx, { x: p.x, y: p.y }, SHOT_RADIUS, t, v.length() > 0.5 ? v : { x: 1, y: -0.3 }, Math.max(0, d.fade), b.getAngle());
  }

  private drawBlock(ctx: CanvasRenderingContext2D, b: Body, d: BlockData): void {
    const p = b.getPosition();
    const { w, h, mat, seed } = d;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(b.getAngle());
    const r = Math.min(w, h) * 0.12;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, r);
    if (mat === "wood") {
      const g = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
      g.addColorStop(0, "#8f5a2c");
      g.addColorStop(1, "#cf9255");
      ctx.fillStyle = g;
      ctx.fill();
      // grain along the long side
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = "rgba(90,50,20,0.45)";
      ctx.lineWidth = 0.025;
      const long = w > h;
      const L = long ? w : h;
      const S = long ? h : w;
      for (let i = 0; i < 3; i++) {
        const off = (hash(seed + i) - 0.5) * S * 0.7;
        ctx.beginPath();
        for (let k = 0; k <= 12; k++) {
          const u = -L / 2 + (L * k) / 12;
          const v = off + Math.sin(u * 3 + seed + i) * S * 0.06;
          if (long) ctx[k ? "lineTo" : "moveTo"](u, v);
          else ctx[k ? "lineTo" : "moveTo"](v, u);
        }
        ctx.stroke();
      }
      ctx.restore();
      ctx.strokeStyle = "#4a2a10";
    } else if (mat === "stone") {
      const g = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
      g.addColorStop(0, "#5c5e6e");
      g.addColorStop(1, "#9799a8");
      ctx.fillStyle = g;
      ctx.fill();
      ctx.fillStyle = "rgba(40,40,55,0.35)";
      for (let i = 0; i < Math.ceil(w * h * 10); i++) {
        ctx.beginPath();
        ctx.arc((hash(seed + i * 3) - 0.5) * w * 0.85, (hash(seed + i * 3 + 1) - 0.5) * h * 0.85, 0.03 + hash(seed + i * 3 + 2) * 0.04, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = "#33343f";
    } else {
      ctx.fillStyle = "rgba(160,220,255,0.32)";
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = "rgba(255,255,255,0.5)";
      ctx.lineWidth = 0.06;
      ctx.beginPath();
      ctx.moveTo(-w / 2, -h * 0.1);
      ctx.lineTo(-w / 2 + Math.min(w, h) * 0.8, h / 2);
      ctx.stroke();
      ctx.restore();
      ctx.strokeStyle = "rgba(225,245,255,0.9)";
    }
    ctx.lineWidth = 0.04;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, r);
    ctx.stroke();

    // cracks as damage accumulates
    const health = d.hp / d.maxHp;
    if (health < 0.7) {
      ctx.strokeStyle = mat === "glass" ? "rgba(255,255,255,0.85)" : "rgba(30,15,5,0.7)";
      ctx.lineWidth = 0.03;
      const cracks = health < 0.35 ? 3 : 1;
      for (let c = 0; c < cracks; c++) {
        let x = (hash(seed + 50 + c) - 0.5) * w * 0.6;
        let y = (hash(seed + 60 + c) - 0.5) * h * 0.6;
        ctx.beginPath();
        ctx.moveTo(x, y);
        for (let k = 0; k < 4; k++) {
          x += (hash(seed + c * 10 + k) - 0.5) * w * 0.35;
          y += (hash(seed + c * 10 + k + 5) - 0.5) * h * 0.5;
          ctx.lineTo(clamp(x, -w / 2, w / 2), clamp(y, -h / 2, h / 2));
        }
        ctx.stroke();
      }
    }
    if (d.flash > 0) {
      ctx.fillStyle = `rgba(255,255,255,${d.flash * 0.5})`;
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, r);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawGem(ctx: CanvasRenderingContext2D, b: Body, d: GemData, t: number): void {
    const p = b.getPosition();
    const c = (l: number, a = 1) => `hsl(${d.hue} 85% ${l}% / ${a})`;
    ctx.save();
    ctx.translate(p.x, p.y);

    // pulsing glow
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const gr = 1.1 + 0.15 * Math.sin(t * 2.5 + d.phase);
    const glow = ctx.createRadialGradient(0, 0, 0.1, 0, 0, gr);
    glow.addColorStop(0, c(70, 0.45 + d.flash * 0.4));
    glow.addColorStop(1, c(60, 0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, gr, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.rotate(b.getAngle());
    // facets: triangles from the center, alternating light and dark
    for (let i = 0; i < 6; i++) {
      const a = GEM_VERTS[i];
      const bb = GEM_VERTS[(i + 1) % 6];
      ctx.fillStyle = c([62, 48, 70, 42, 56, 50][i] + d.flash * 25);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(a.x, a.y);
      ctx.lineTo(bb.x, bb.y);
      ctx.closePath();
      ctx.fill();
    }
    // inner table
    ctx.fillStyle = c(82, 0.7);
    ctx.beginPath();
    GEM_VERTS.forEach((v, i) => (i ? ctx.lineTo(v.x * 0.45, v.y * 0.45) : ctx.moveTo(v.x * 0.45, v.y * 0.45)));
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = c(90, 0.9);
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    GEM_VERTS.forEach((v, i) => (i ? ctx.lineTo(v.x, v.y) : ctx.moveTo(v.x, v.y)));
    ctx.closePath();
    ctx.stroke();

    // twinkle
    const tw = Math.max(0, Math.sin(t * 1.6 + d.phase * 2));
    if (tw > 0.85) {
      const s = (tw - 0.85) / 0.15;
      ctx.rotate(-b.getAngle());
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = `rgba(255,255,255,${s})`;
      const x = -0.15;
      const y = 0.18;
      const L = 0.3 * s;
      ctx.beginPath();
      ctx.moveTo(x - L, y);
      ctx.lineTo(x, y + 0.03);
      ctx.lineTo(x + L, y);
      ctx.lineTo(x, y - 0.03);
      ctx.closePath();
      ctx.moveTo(x, y - L);
      ctx.lineTo(x + 0.03, y);
      ctx.lineTo(x, y + L);
      ctx.lineTo(x - 0.03, y);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  /** Thumb and index dots and the pinch ring for every hand; a ring for the mouse while pressed. */
  private drawPointers(ctx: CanvasRenderingContext2D, t: number): void {
    const { dpr } = this.view;
    for (const p of this.pointers) {
      if (!p.visible) continue;
      const pin = this.view.toScreen(p.pos);
      const grabbing = p.key === this.grabKey;
      const building = this.build && (p.key === this.build.keyA || p.key === this.build.keyB);
      if (p.isMouse && !p.pinched) continue;

      ctx.save();
      // only the pinching fingers: thumb and index
      p.tips.slice(0, 2).forEach((tip) => {
        const s = this.view.toScreen(tip);
        const r = 7 * dpr;
        const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, r * 2.5);
        g.addColorStop(0, "rgba(255,220,150,0.5)");
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(s.x, s.y, r * 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffe2a8";
        ctx.beginPath();
        ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
        ctx.fill();
      });

      const open = 1 - p.closeness;
      const ringR = (10 + open * 22) * dpr;
      const color = grabbing ? "255,170,80" : building ? "255,215,140" : "255,255,255";
      if (p.pinched) {
        const g = ctx.createRadialGradient(pin.x, pin.y, 0, pin.x, pin.y, ringR * 2.2);
        g.addColorStop(0, `rgba(${color},0.55)`);
        g.addColorStop(1, `rgba(${color},0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(pin.x, pin.y, ringR * 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = `rgba(${color},${p.pinched ? 0.95 : 0.55})`;
      ctx.lineWidth = (p.pinched ? 3 : 2) * dpr;
      ctx.beginPath();
      ctx.arc(pin.x, pin.y, ringR + (p.pinched ? Math.sin(t * 8) * dpr : 0), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }
}
