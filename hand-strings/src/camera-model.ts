import type { NormalizedLandmark } from "@mediapipe/tasks-vision";

/**
 * Whether to use hand depth (the Z axis). Disabled for now: strings lie in the screen plane
 * and every point is placed at the fixed depth FLAT_DEPTH_M.
 * true enables depth estimation, mouse orbiting of the scene and the floor grid.
 */
export const USE_DEPTH = false;
export const FLAT_DEPTH_M = 0.6;

/**
 * Approximate horizontal field of view of the webcam. Browsers do not expose camera intrinsics.
 * An error in FOV slightly stretches or compresses depth but does not affect relative motion.
 */
export const CAMERA_HFOV_DEG = 65;

export interface Intrinsics {
  width: number;
  height: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  /** Vertical FOV in degrees, for the Three.js perspective camera. */
  vfovDeg: number;
}

export function intrinsicsFor(width: number, height: number): Intrinsics {
  const fx = width / 2 / Math.tan((CAMERA_HFOV_DEG * Math.PI) / 360);
  const fy = fx; // square pixels
  const vfovDeg = (2 * Math.atan(height / 2 / fy) * 180) / Math.PI;
  return { width, height, fx, fy, cx: width / 2, cy: height / 2, vfovDeg };
}

export type Vec3 = { x: number; y: number; z: number };

/**
 * Hand position relative to the camera (meters, OpenCV axes: x right, y down, z forward).
 *
 * MediaPipe gives two sets of points for the same hand:
 *  - worldLandmarks: 3D in meters, but relative to the hand's own center;
 *  - landmarks: the projection of the same points onto the image.
 * worldLandmarks axes are aligned with the camera, so only the translation T is unknown.
 * For each point: u = fx·(X+Tx)/(Z+Tz) + cx, v = fy·(Y+Ty)/(Z+Tz) + cy.
 * This is linear in T, so we solve it with least squares over all 21 points.
 */
export function solveHandTranslation(
  lm: NormalizedLandmark[],
  world: NormalizedLandmark[],
  k: Intrinsics,
): Vec3 | null {
  // Normal equations AᵀA·T = Aᵀb (3×3 matrix)
  let a00 = 0, a01 = 0, a02 = 0, a11 = 0, a12 = 0, a22 = 0;
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < lm.length; i++) {
    const du = lm[i].x * k.width - k.cx;
    const dv = lm[i].y * k.height - k.cy;
    const { x: X, y: Y, z: Z } = world[i];
    // row for u: [fx, 0, -du]·T = du·Z − fx·X
    const bu = du * Z - k.fx * X;
    a00 += k.fx * k.fx;
    a02 += -k.fx * du;
    a22 += du * du;
    b0 += k.fx * bu;
    b2 += -du * bu;
    // row for v: [0, fy, -dv]·T = dv·Z − fy·Y
    const bv = dv * Z - k.fy * Y;
    a11 += k.fy * k.fy;
    a12 += -k.fy * dv;
    a22 += dv * dv;
    b1 += k.fy * bv;
    b2 += -dv * bv;
  }
  // Solve the symmetric system with Cramer's rule
  const m = [
    [a00, a01, a02],
    [a01, a11, a12],
    [a02, a12, a22],
  ];
  const det3 = (q: number[][]) =>
    q[0][0] * (q[1][1] * q[2][2] - q[1][2] * q[2][1]) -
    q[0][1] * (q[1][0] * q[2][2] - q[1][2] * q[2][0]) +
    q[0][2] * (q[1][0] * q[2][1] - q[1][1] * q[2][0]);
  const d = det3(m);
  if (!Number.isFinite(d) || Math.abs(d) < 1e-9) return null;
  const b = [b0, b1, b2];
  const col = (c: number) => m.map((row, r) => row.map((v, j) => (j === c ? b[r] : v)));
  const t = { x: det3(col(0)) / d, y: det3(col(1)) / d, z: det3(col(2)) / d };
  // Reject obviously wrong solutions (hand closer than 10 cm or farther than 3 m)
  if (!Number.isFinite(t.z) || t.z < 0.1 || t.z > 3) return null;
  return t;
}
