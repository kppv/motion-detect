/**
 * Approximate horizontal field of view of the webcam. Browsers do not expose camera intrinsics;
 * only the frame size matters for pinch detection (image-space distances are in pixels).
 */
export const CAMERA_HFOV_DEG = 65;

export interface Intrinsics {
  width: number;
  height: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
}

export function intrinsicsFor(width: number, height: number): Intrinsics {
  const fx = width / 2 / Math.tan((CAMERA_HFOV_DEG * Math.PI) / 360);
  return { width, height, fx, fy: fx, cx: width / 2, cy: height / 2 };
}
