import type { NormalizedLandmark } from "@mediapipe/tasks-vision";

/** Indices of the 21 MediaPipe hand landmarks. */
export const LM = {
  WRIST: 0,
  THUMB_CMC: 1, THUMB_MCP: 2, THUMB_IP: 3, THUMB_TIP: 4,
  INDEX_MCP: 5, INDEX_PIP: 6, INDEX_DIP: 7, INDEX_TIP: 8,
  MIDDLE_MCP: 9, MIDDLE_PIP: 10, MIDDLE_DIP: 11, MIDDLE_TIP: 12,
  RING_MCP: 13, RING_PIP: 14, RING_DIP: 15, RING_TIP: 16,
  PINKY_MCP: 17, PINKY_PIP: 18, PINKY_DIP: 19, PINKY_TIP: 20,
} as const;

export type FingerName = "thumb" | "index" | "middle" | "ring" | "pinky";

export interface Finger {
  name: FingerName;
  label: string;
  color: string;
  /** Finger landmarks from base to tip. */
  joints: number[];
}

export const FINGERS: Finger[] = [
  { name: "thumb",  label: "Thumb",  color: "#ff5c5c", joints: [1, 2, 3, 4] },
  { name: "index",  label: "Index",  color: "#ffb347", joints: [5, 6, 7, 8] },
  { name: "middle", label: "Middle", color: "#f5f55c", joints: [9, 10, 11, 12] },
  { name: "ring",   label: "Ring",   color: "#5cf58a", joints: [13, 14, 15, 16] },
  { name: "pinky",  label: "Pinky",  color: "#5cb8ff", joints: [17, 18, 19, 20] },
];

type P = { x: number; y: number; z: number };

const sub = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: P, b: P) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: P) => Math.hypot(a.x, a.y, a.z);

/** Angle at joint b (degrees) between segments b→a and b→c. 180° means a straight finger. */
function jointAngle(a: P, b: P, c: P): number {
  const u = sub(a, b);
  const v = sub(c, b);
  const cos = dot(u, v) / (len(u) * len(v) || 1);
  return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
}

/**
 * Whether a finger is extended.
 * Uses world landmarks (meters), which do not depend on hand rotation
 * relative to the camera or on the distance to it.
 */
export function isFingerExtended(world: P[], finger: Finger): boolean {
  const [j0, j1, j2, j3] = finger.joints.map((i) => world[i]);

  if (finger.name === "thumb") {
    // Thumb: straight at the IP joint and the tip is away from the index finger base.
    const straight = jointAngle(j1, j2, j3) > 150;
    const away =
      len(sub(j3, world[LM.INDEX_MCP])) > len(sub(j1, world[LM.INDEX_MCP])) * 1.1;
    return straight && away;
  }

  // Other fingers: bending at the MCP, PIP and DIP joints.
  const wrist = world[LM.WRIST];
  const pip = jointAngle(wrist, j0, j1) > 120 && jointAngle(j0, j1, j2) > 150;
  const dip = jointAngle(j1, j2, j3) > 140;
  return pip && dip;
}

export interface HandState {
  /** Left / Right from the person's own point of view. */
  side: "Left" | "Right";
  score: number;
  extended: Record<FingerName, boolean>;
  count: number;
}

export function analyzeHand(
  world: NormalizedLandmark[],
  mpLabel: string,
  score: number,
): HandState {
  const extended = {} as Record<FingerName, boolean>;
  for (const f of FINGERS) extended[f.name] = isFingerExtended(world, f);
  return {
    // MediaPipe's docs say the label assumes a mirrored (selfie) image, and webcam frames are not
    // mirrored, so swapping it looked right. In practice the label already names the person's own
    // hand (checked on a MacBook webcam): swapping it mixed up the hands.
    side: mpLabel === "Right" ? "Right" : "Left",
    score,
    extended,
    count: Object.values(extended).filter(Boolean).length,
  };
}
