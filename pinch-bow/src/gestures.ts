import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { LM } from "./landmarks";
import type { Intrinsics } from "./camera-model";
import { measurePinch, type PinchMeasures } from "./pinch-measure";

/*
 * Whether a hand is pinching is decided from distances divided by palm size. Measured values:
 *  - 3D tip distance: pinched 0.05–0.2, relaxed 0.25–0.4; a rotated hand inflates it to 0.4–0.9
 *    even while pinched, because the model sees occluded fingers poorly;
 *  - the smaller of the 3D and image-space distances ("hold"): pinched 0.04–0.12 at any rotation,
 *    close but not touching 0.16–0.3, opened a little 0.3–0.55, wide open 0.8–1.0.
 */

/** Press when the 3D tip distance is below this… */
const PINCH_ON = 0.17;
/** …or when the image-space distance is tiny and the 3D one does not say "clearly open" (rotated hand). */
const PINCH_ON_2D = 0.12;
const PINCH_ON_TILTED_3D = 0.7;
/** Release when "hold" rises above this. */
const PINCH_OFF = 0.2;
/** Used only to draw the pinch indicator: this distance counts as fully open. */
const OPEN_RATIO = 0.9;

/** Smoothing of distances (removes single-frame tracking outliers). */
const SMOOTH = 0.45;
/** How long (ms) a new state must persist before it is accepted. */
const PRESS_MS = 80;
const RELEASE_MS = 150;
/** Smoothing of the on-screen position: 0 = frozen, 1 = no smoothing. */
const SMOOTH_XY = 0.5;

export interface Pinch {
  /** Whether thumb and index are pinched (after smoothing and debouncing). */
  active: boolean;
  /** Pinch point in normalized coordinates of the original (non-mirrored) frame. */
  x: number;
  y: number;
  /** How closed the pinch looks, 0 open … 1 closed, for the on-screen indicator. */
  closeness: number;
}

const ema = (prev: number, next: number, k: number) =>
  Number.isNaN(prev) ? next : prev + (next - prev) * k;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Tracks one hand's pinch across frames: smoothing + hysteresis + debouncing. */
export class PinchTracker {
  private active = false;
  /** Since when the raw state differs from the current one (−1 if it does not). */
  private pendingSince = -1;
  private tip3d = NaN;
  private tip2d = NaN;
  private hold = NaN;
  private u = NaN; // pixels
  private v = NaN;
  /** Raw measures of the latest frame (for debugging). */
  measures: PinchMeasures | null = null;
  /** Last result, kept while the hand briefly disappears from the frame. */
  last: Pinch | null = null;
  lastSeen = 0;
  /** Last wrist position (normalized frame coordinates), used to recognize the hand next frame. */
  wrist = { x: NaN, y: NaN };

  update(lm: NormalizedLandmark[], world: NormalizedLandmark[], k: Intrinsics, now: number): Pinch {
    const m = measurePinch(lm, world, k);
    this.measures = m;
    this.wrist = { x: lm[LM.WRIST].x, y: lm[LM.WRIST].y };

    this.tip3d = ema(this.tip3d, m.tip3d, SMOOTH);
    this.tip2d = ema(this.tip2d, m.tip2d, SMOOTH);
    this.hold = ema(this.hold, Math.min(m.tip3d, m.tip2d), SMOOTH);
    const pressed =
      this.tip3d < PINCH_ON || (this.tip2d < PINCH_ON_2D && this.tip3d < PINCH_ON_TILTED_3D);
    const want = this.active ? this.hold < PINCH_OFF : pressed;
    const closeness = clamp01(1 - (this.hold - PINCH_ON) / (OPEN_RATIO - PINCH_ON));

    // Debounce: the state changes only if the new one lasts PRESS_MS / RELEASE_MS.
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

    this.last = { active: this.active, x: this.u / k.width, y: this.v / k.height, closeness };
    this.lastSeen = now;
    return this.last;
  }

  /** Debug snapshot of the smoothed values. */
  debug(): { tip3d: number; tip2d: number; hold: number } {
    return { tip3d: this.tip3d, tip2d: this.tip2d, hold: this.hold };
  }
}
