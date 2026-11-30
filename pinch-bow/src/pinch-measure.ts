import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { LM } from "./landmarks";
import type { Intrinsics } from "./camera-model";

type P = { x: number; y: number; z: number };
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Thumb tip ↔ index tip distances, divided by palm size (wrist → middle finger base). */
export interface PinchMeasures {
  /** In 3D (worldLandmarks). */
  tip3d: number;
  /** In the image. */
  tip2d: number;
}

export function measurePinch(lm: NormalizedLandmark[], world: NormalizedLandmark[], k: Intrinsics): PinchMeasures {
  const px = (p: NormalizedLandmark): P => ({ x: p.x * k.width, y: p.y * k.height, z: 0 });
  const palm3 = dist(world[LM.WRIST], world[LM.MIDDLE_MCP]) || 1;
  const palm2 = dist(px(lm[LM.WRIST]), px(lm[LM.MIDDLE_MCP])) || 1;
  return {
    tip3d: dist(world[LM.THUMB_TIP], world[LM.INDEX_TIP]) / palm3,
    tip2d: dist(px(lm[LM.THUMB_TIP]), px(lm[LM.INDEX_TIP])) / palm2,
  };
}
