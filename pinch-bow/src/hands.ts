import {
  FilesetResolver,
  HandLandmarker,
  type HandLandmarkerResult,
} from "@mediapipe/tasks-vision";
import { LM } from "./landmarks";
import { PinchTracker } from "./gestures";
import { OneEuro2D } from "./smoothing";
import { intrinsicsFor, type Intrinsics } from "./camera-model";

const BASE = import.meta.env.BASE_URL;

/** A lost hand keeps its last state this long (ms), so short tracking dropouts do not break a pinch. */
const HAND_LOST_MS = 400;
/** Max wrist travel between frames (normalized) for a detection to count as the same hand. */
const HAND_MATCH_DIST = 0.25;
/** Two detections closer than this are one hand detected twice. */
const HAND_DUP_DIST = 0.04;
/**
 * Part of the camera frame cut off on every side before mapping it to the screen:
 * a hand near the frame edge is detected poorly, so the screen edges map to a bit inside the frame.
 */
const FRAME_MARGIN = 0.06;

const TIPS = [LM.THUMB_TIP, LM.INDEX_TIP, LM.MIDDLE_TIP, LM.RING_TIP, LM.PINKY_TIP];

export interface Point {
  x: number;
  y: number;
}

export interface Hand {
  key: string;
  /** Seen in the latest camera frame; lost hands are kept for a moment with their last state. */
  visible: boolean;
  pinched: boolean;
  /** How closed the thumb and index are: 0 open, 1 closed. */
  closeness: number;
  /** Pinch point in normalized screen coordinates (0..1, mirrored like a mirror). */
  pinch: Point;
  /** Fingertips from thumb to pinky, normalized screen coordinates. */
  tips: Point[];
}

/** Camera frame coordinates → mirrored normalized screen coordinates. */
function toScreen(x: number, y: number): Point {
  const span = 1 - 2 * FRAME_MARGIN;
  return { x: (1 - x - FRAME_MARGIN) / span, y: (y - FRAME_MARGIN) / span };
}

async function createLandmarker(): Promise<HandLandmarker> {
  const vision = await FilesetResolver.forVisionTasks(`${BASE}wasm`);
  const options = {
    baseOptions: { modelAssetPath: `${BASE}models/hand_landmarker.task` },
    runningMode: "VIDEO" as const,
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  };
  try {
    return await HandLandmarker.createFromOptions(vision, {
      ...options,
      baseOptions: { ...options.baseOptions, delegate: "GPU" },
    });
  } catch (e) {
    console.warn("GPU unavailable, falling back to CPU", e);
    return HandLandmarker.createFromOptions(vision, {
      ...options,
      baseOptions: { ...options.baseOptions, delegate: "CPU" },
    });
  }
}

/** Webcam + MediaPipe: the video is never shown, only hands and pinches come out. */
export class HandInput {
  hands: Hand[] = [];
  private landmarker: HandLandmarker | null = null;
  private k: Intrinsics | null = null;
  private trackers = new Map<string, PinchTracker>();
  private tips = new Map<string, Point[]>();
  /** One filter per fingertip per hand: raw landmarks jitter by a few pixels every frame. */
  private tipFilters = new Map<string, OneEuro2D[]>();
  private nextId = 1;
  private lastVideoTime = -1;

  constructor(private video: HTMLVideoElement) {}

  async start(): Promise<void> {
    const [landmarker] = await Promise.all([createLandmarker(), this.startCamera()]);
    this.landmarker = landmarker;
  }

  private async startCamera(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
      audio: false,
    });
    this.video.srcObject = stream;
    await new Promise<void>((r) => (this.video.onloadedmetadata = () => r()));
    await this.video.play();
    this.k = intrinsicsFor(this.video.videoWidth, this.video.videoHeight);
  }

  /** Runs detection if the camera has a new frame. */
  update(now: number): void {
    const { landmarker, k, video } = this;
    if (!landmarker || !k || video.readyState < 2 || video.currentTime === this.lastVideoTime) {
      this.expire(now);
      return;
    }
    this.lastVideoTime = video.currentTime;
    const res = landmarker.detectForVideo(video, now);
    const keys = this.matchHands(res);
    const seen = new Set<string>();
    res.landmarks.forEach((lm, i) => {
      const key = keys[i];
      if (!key) return;
      let tracker = this.trackers.get(key);
      if (!tracker) this.trackers.set(key, (tracker = new PinchTracker()));
      tracker.update(lm, res.worldLandmarks[i], k, now);
      let filters = this.tipFilters.get(key);
      if (!filters) this.tipFilters.set(key, (filters = TIPS.map(() => new OneEuro2D())));
      this.tips.set(
        key,
        TIPS.map((t, j) => {
          const p = filters![j].filter(lm[t].x, lm[t].y, now);
          return toScreen(p.x, p.y);
        }),
      );
      seen.add(key);
    });
    this.expire(now, seen);
  }

  private expire(now: number, seen?: Set<string>): void {
    const hands: Hand[] = [];
    for (const [key, tracker] of this.trackers) {
      if (now - tracker.lastSeen > HAND_LOST_MS) {
        this.trackers.delete(key);
        this.tips.delete(key);
        this.tipFilters.delete(key);
        continue;
      }
      const p = tracker.last;
      if (!p) continue;
      const visible = seen ? seen.has(key) : (this.hands.find((h) => h.key === key)?.visible ?? false);
      hands.push({
        key,
        visible,
        pinched: p.active,
        closeness: p.closeness,
        pinch: toScreen(p.x, p.y),
        tips: this.tips.get(key) ?? [],
      });
    }
    this.hands = hands;
  }

  /**
   * Matches detections to trackers by wrist position rather than MediaPipe's Left/Right label,
   * which sometimes flips and would give one hand two trackers.
   */
  private matchHands(res: HandLandmarkerResult): string[] {
    const wrists = res.landmarks.map((lm) => lm[LM.WRIST]);
    const keep = wrists.map(
      (w, i) => !wrists.some((o, j) => j < i && Math.hypot(w.x - o.x, w.y - o.y) < HAND_DUP_DIST),
    );
    const pairs: { i: number; key: string; d: number }[] = [];
    wrists.forEach((w, i) => {
      if (!keep[i]) return;
      for (const [key, t] of this.trackers) {
        const d = Math.hypot(w.x - t.wrist.x, w.y - t.wrist.y);
        if (d < HAND_MATCH_DIST) pairs.push({ i, key, d });
      }
    });
    pairs.sort((a, b) => a.d - b.d);
    const keys = wrists.map(() => "");
    const used = new Set<string>();
    for (const { i, key } of pairs) {
      if (keys[i] || used.has(key)) continue;
      keys[i] = key;
      used.add(key);
    }
    return keys.map((key, i) => (!keep[i] ? "" : key || `h${this.nextId++}`));
  }
}
