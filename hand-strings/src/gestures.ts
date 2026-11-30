import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { LM } from "./fingers";
import {
  FLAT_DEPTH_M,
  USE_DEPTH,
  solveHandTranslation,
  type Intrinsics,
  type Vec3,
} from "./camera-model";

type P = { x: number; y: number; z: number };
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * How closed the pinch is: distance between the thumb and index fingertips
 * divided by palm size (wrist → middle finger base).
 *
 * Measured values (3D estimate from worldLandmarks):
 *  - pinched: 0.05–0.2; "almost pinched" and a relaxed hand: 0.25–0.4;
 *  - holding with a tilted hand: the model sees occluded fingers poorly, the value drifts to 0.3–0.5;
 *  - actually opened: 0.8–1.0.
 * So pressing is strict (3D only, threshold 0.22) while holding is tolerant: threshold 0.6, using
 * the smaller of the 3D and image-space estimates (occluded fingertips stay close in the image).
 */
const PINCH_ON = 0.22;
const PINCH_OFF = 0.6;
/** Smoothing of the finger distance itself (removes single-frame tracking outliers). */
const SMOOTH_RATIO = 0.4;
/** How long (ms) a new state must persist before it is accepted. */
const PRESS_MS = 100;
const RELEASE_MS = 250;

/** Smoothing of the on-screen position: 0 = frozen, 1 = no smoothing. */
const SMOOTH_XY = 0.5;
/** Depth is noisier, so it is smoothed more. */
const SMOOTH_Z = 0.25;

export { PINCH_ON, PINCH_OFF };

export interface Pinch {
  /** Whether thumb and index are pinched (after smoothing and debouncing). */
  active: boolean;
  /** Pinch point in normalized coordinates of the original (non-mirrored) frame. */
  x: number;
  y: number;
  /** Pinch point in 3D relative to the camera, meters (x right, y down, z away). Null if depth is unknown. */
  pos: Vec3 | null;
  /** Smoothed normalized finger distance (3D), used for pressing. */
  ratio: number;
  /** Same for holding: the smaller of the 3D and image-space estimates. */
  hold: number;
}

const ema = (prev: number, next: number, k: number) =>
  Number.isNaN(prev) ? next : prev + (next - prev) * k;

/** Tracks one hand's pinch across frames: smoothing + hysteresis + debouncing. */
export class PinchTracker {
  private active = false;
  /** Since when the raw state differs from the current one (−1 if it does not). */
  private pendingSince = -1;
  private ratio = NaN;
  /** For holding: the smaller of the 3D and image-space estimates. */
  private holdRatio = NaN;
  private u = NaN; // pixels
  private v = NaN;
  private z = NaN; // meters
  /** Last result, kept while the hand briefly disappears from the frame. */
  last: Pinch | null = null;
  lastSeen = 0;
  /** Last wrist position (normalized frame coordinates), used to recognize the hand next frame. */
  wrist = { x: NaN, y: NaN };

  update(
    lm: NormalizedLandmark[],
    world: NormalizedLandmark[],
    k: Intrinsics,
    now: number,
  ): Pinch {
    const ratio3d =
      dist(world[LM.THUMB_TIP], world[LM.INDEX_TIP]) /
      (dist(world[LM.WRIST], world[LM.MIDDLE_MCP]) || 1);
    const px = (p: NormalizedLandmark) => ({ x: p.x * k.width, y: p.y * k.height, z: 0 });
    const ratio2d =
      dist(px(lm[LM.THUMB_TIP]), px(lm[LM.INDEX_TIP])) /
      (dist(px(lm[LM.WRIST]), px(lm[LM.MIDDLE_MCP])) || 1);
    this.ratio = ema(this.ratio, ratio3d, SMOOTH_RATIO);
    this.holdRatio = ema(this.holdRatio, Math.min(ratio3d, ratio2d), SMOOTH_RATIO);
    this.wrist = { x: lm[LM.WRIST].x, y: lm[LM.WRIST].y };

    // Hysteresis + debounce: the state changes only if the new one lasts PRESS_MS / RELEASE_MS.
    const want = this.active ? this.holdRatio < PINCH_OFF : this.ratio < PINCH_ON;
    if (want === this.active) {
      this.pendingSince = -1;
    } else {
      if (this.pendingSince < 0) this.pendingSince = now;
      if (now - this.pendingSince >= (want ? PRESS_MS : RELEASE_MS)) {
        this.active = want;
        this.pendingSince = -1;
      }
    }

    const t = lm[LM.THUMB_TIP];
    const i = lm[LM.INDEX_TIP];
    this.u = ema(this.u, ((t.x + i.x) / 2) * k.width, SMOOTH_XY);
    this.v = ema(this.v, ((t.y + i.y) / 2) * k.height, SMOOTH_XY);

    const tr = USE_DEPTH ? solveHandTranslation(lm, world, k) : null;
    if (!USE_DEPTH) {
      this.z = FLAT_DEPTH_M;
    } else if (tr) {
      const z = tr.z + (world[LM.THUMB_TIP].z + world[LM.INDEX_TIP].z) / 2;
      this.z = ema(this.z, z, SMOOTH_Z);
    }

    // X and Y are rebuilt from the smoothed screen point and the depth,
    // so the endpoint always projects onto the fingers and depth noise does not shift it.
    const pos = Number.isNaN(this.z)
      ? null
      : {
          x: ((this.u - k.cx) * this.z) / k.fx,
          y: ((this.v - k.cy) * this.z) / k.fy,
          z: this.z,
        };
    this.last = {
      active: this.active,
      x: this.u / k.width,
      y: this.v / k.height,
      pos,
      ratio: this.ratio,
      hold: this.holdRatio,
    };
    this.lastSeen = now;
    return this.last;
  }
}
