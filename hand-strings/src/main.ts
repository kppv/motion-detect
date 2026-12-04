import {
  FilesetResolver,
  HandLandmarker,
  type HandLandmarkerResult,
  type NormalizedLandmark,
} from "@mediapipe/tasks-vision";
import { FINGERS, LM, analyzeHand, type HandState } from "./fingers";
import { PINCH_ON, PinchTracker, type Pinch } from "./gestures";
import { LineScene, type GrabTarget, type Vec2 } from "./scene";
import { StringSynth } from "./audio";
import { noteForLength } from "./music";
import { USE_DEPTH, intrinsicsFor, type Intrinsics } from "./camera-model";

/** How long (ms) a hand may vanish from the frame while keeping its pinch state. */
const HAND_LOST_MS = 400;
/** How long (ms) to tolerate fewer than two pinches before committing the string. */
const RELEASE_GRACE_MS = 250;
/** How long (ms) both hands must pinch before a new string starts. */
const START_HOLD_MS = 120;
/** If the pinch returns within this time near the ends of the committed string, resume it. */
const RESUME_MS = 800;
const RESUME_DIST_M = 0.08;
/** Strings shorter than this (meters) are discarded. */
const MIN_LINE_M = 0.03;
/** How far a finger must move past a string to count as crossing it (pixels @1280). */
const PLUCK_HYST_PX_AT_1280 = 5;
/** Minimum interval between plucks of the same string. */
const PLUCK_COOLDOWN_MS = 90;
/** Hands farther than this (fraction of frame width) from a previous position are treated as new. */
const HAND_MATCH_DIST = 0.25;
/** Two detected hands closer than this are duplicates of the same hand. */
const HAND_DUP_DIST = 0.04;
/** Fingertips that can pluck strings. */
const TIPS = [LM.THUMB_TIP, LM.INDEX_TIP, LM.MIDDLE_TIP, LM.RING_TIP, LM.PINKY_TIP];

/** Snap and grab radius in pixels of a 1280-wide frame (scaled to the actual resolution). */
const SNAP_PX_AT_1280 = 40;
const snapPx = () => (SNAP_PX_AT_1280 * intrinsics.width) / 1280;

const BASE = import.meta.env.BASE_URL;

const video = document.querySelector<HTMLVideoElement>("#video")!;
const canvas = document.querySelector<HTMLCanvasElement>("#overlay")!;
const ctx = canvas.getContext("2d")!;
const statusEl = document.querySelector<HTMLDivElement>("#status")!;
const panel = document.querySelector<HTMLElement>("#panel")!;
const linesCount = document.querySelector<HTMLElement>("#lines-count")!;
const stage = document.querySelector<HTMLElement>(".stage")!;
const lineScene = new LineScene(document.querySelector<HTMLCanvasElement>("#scene")!);
lineScene.onViewChange = (fromCamera) => stage.classList.toggle("orbiting", !fromCamera);
let intrinsics: Intrinsics = intrinsicsFor(1280, 720);
// Orbit hints and the reset-view button only make sense in 3D mode
document.querySelectorAll<HTMLElement>(".depth-only").forEach((el) => (el.hidden = !USE_DEPTH));

const updateLinesCount = () => (linesCount.textContent = `Strings: ${lineScene.count}`);
const undo = () => {
  if (lineScene.isDragging || lineScene.hasPreview) return; // do not interfere with the current gesture
  lineScene.undo();
  updateLinesCount();
};
const clear = () => (lineScene.clear(), updateLinesCount());
document.querySelector("#undo")!.addEventListener("click", undo);
document.querySelector("#clear")!.addEventListener("click", clear);
const synth = new StringSynth();
const soundBtn = document.querySelector<HTMLButtonElement>("#sound")!;
const updateSoundBtn = () => (soundBtn.textContent = synth.muted ? "🔇 Sound off" : "🔊 Sound on");
// Sound is on by default. Browsers keep audio suspended until a real user gesture,
// so the context is created now and resumed by the first click or key press.
void synth.start();
updateSoundBtn();
soundBtn.addEventListener("click", () => {
  synth.muted = !synth.muted;
  if (!synth.muted) void synth.start();
  updateSoundBtn();
});
const resumeSound = () => void synth.start();
window.addEventListener("pointerdown", resumeSound, { once: true, capture: true });
window.addEventListener("keydown", resumeSound, { once: true, capture: true });
document.querySelector("#reset-view")!.addEventListener("click", () => lineScene.resetView());
window.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) return;
  if (e.code === "KeyZ") undo();
  if (e.code === "KeyS") {
    skeletonBox.checked = !skeletonBox.checked;
    showSkeleton = skeletonBox.checked;
  }
  if (e.code === "KeyC") clear();
  if (e.code === "KeyV" && USE_DEPTH) lineScene.resetView();
});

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

// ---------- Camera ----------

const cameraSelect = document.querySelector<HTMLSelectElement>("#camera")!;
const CAMERA_KEY = "hand-strings:camera";
let currentStream: MediaStream | null = null;

async function startCamera(deviceId?: string): Promise<void> {
  currentStream?.getTracks().forEach((t) => t.stop());
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: "user" }),
    },
    audio: false,
  });
  currentStream = stream;
  video.srcObject = stream;
  await new Promise<void>((r) => (video.onloadedmetadata = () => r()));
  await video.play();
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  intrinsics = intrinsicsFor(video.videoWidth, video.videoHeight);
  lineScene.setSize(intrinsics);
  pinchTrackers.clear();

  setupZoom(stream.getVideoTracks()[0]);

  const activeId = stream.getVideoTracks()[0]?.getSettings().deviceId;
  if (activeId) localStorage.setItem(CAMERA_KEY, activeId);
  await refreshCameraList(activeId);
}

// Hardware zoom via the `zoom` constraint. Not every camera/browser supports it:
// if getCapabilities() does not report it, the slider stays hidden.
const zoomRow = document.querySelector<HTMLElement>("#zoom-row")!;
const zoomInput = document.querySelector<HTMLInputElement>("#zoom")!;
const zoomValue = document.querySelector<HTMLElement>("#zoom-value")!;
type ZoomRange = { min: number; max: number; step?: number };

function setupZoom(track: MediaStreamTrack | undefined) {
  const caps = track?.getCapabilities?.() as { zoom?: ZoomRange } | undefined;
  const zoom = caps?.zoom;
  if (!track || !zoom || zoom.max <= zoom.min) {
    zoomRow.hidden = true;
    return;
  }
  const current = (track.getSettings() as { zoom?: number }).zoom ?? zoom.min;
  zoomInput.min = String(zoom.min);
  zoomInput.max = String(zoom.max);
  zoomInput.step = String(zoom.step || 0.1);
  zoomInput.value = String(current);
  zoomValue.textContent = `${current.toFixed(1)}×`;
  zoomRow.hidden = false;
  zoomInput.oninput = async () => {
    const value = Number(zoomInput.value);
    zoomValue.textContent = `${value.toFixed(1)}×`;
    try {
      await track.applyConstraints({ advanced: [{ zoom: value } as MediaTrackConstraintSet] });
    } catch (e) {
      console.warn("Zoom was not applied", e);
    }
  };
}

/** Browsers only expose camera labels after permission is granted, so the list is built after getUserMedia. */
async function refreshCameraList(activeId = cameraSelect.value) {
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter(
    (d) => d.kind === "videoinput",
  );
  cameraSelect.innerHTML = cams
    .map((c, i) => `<option value="${c.deviceId}">${c.label || `Camera ${i + 1}`}</option>`)
    .join("");
  if (activeId) cameraSelect.value = activeId;
}

/** The last selected camera, if it is currently connected. */
async function savedCameraId(): Promise<string | undefined> {
  const saved = localStorage.getItem(CAMERA_KEY);
  if (!saved) return undefined;
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.some((d) => d.deviceId === saved) ? saved : undefined;
}

cameraSelect.addEventListener("change", async () => {
  statusEl.textContent = "Switching camera…";
  try {
    await startCamera(cameraSelect.value);
  } catch (e) {
    console.error(e);
    statusEl.textContent = `Camera unavailable: ${(e as Error).message}`;
  }
});
// A camera was plugged in or out (e.g. an iPhone): refresh the list.
navigator.mediaDevices.addEventListener("devicechange", () => refreshCameraList());

// ---------- Drawing ----------

/**
 * Pinch indicator: the ring shrinks as the fingers close (shows how close the pinch is to firing);
 * once pinched it becomes a tight ring with a dot.
 */
function drawPinch(p: Pinch) {
  const s = canvas.width / 640;
  const x = p.x * canvas.width;
  const y = p.y * canvas.height;
  // 0 = fingers far apart (ratio ≥ 0.8), 1 = at the pinch threshold
  // "hold" (smaller of 3D and image distance), so the ring also closes for a hand turned sideways
  const closeness = Math.min(1, Math.max(0, (0.8 - p.hold) / (0.8 - PINCH_ON)));
  ctx.lineWidth = 3 * s;
  ctx.strokeStyle = p.active ? "#fff" : `rgba(255,255,255,${0.3 + 0.5 * closeness})`;
  ctx.beginPath();
  ctx.arc(x, y, (p.active ? 10 : 24 - 12 * closeness) * s, 0, Math.PI * 2);
  ctx.stroke();
  if (p.active) {
    ctx.fillStyle = "#ffffffcc";
    ctx.beginPath();
    ctx.arc(x, y, 5 * s, 0, Math.PI * 2);
    ctx.fill();
  }
}

function renderPanel(states: HandState[]) {
  if (states.length === 0) {
    panel.innerHTML = `<div class="hand empty">No hands in frame</div>`;
    return;
  }
  panel.innerHTML = states
    .map(
      (h) => `
      <div class="hand">
        <h2>${h.side} hand <small>(${(h.score * 100).toFixed(0)}%)</small></h2>
        <div class="count">${h.count} ✋</div>
        <ul class="fingers">
          ${FINGERS.map(
            (f) =>
              `<li><span style="color:${f.color}">${f.label}</span>
               <span class="${h.extended[f.name] ? "up" : "down"}">
                 ${h.extended[f.name] ? "extended" : "bent"}</span></li>`,
          ).join("")}
        </ul>
      </div>`,
    )
    .join("");
}

// ---------- Main loop ----------

/**
 * Pinch trackers keyed by hand. A tracker lives for HAND_LOST_MS after its hand disappears,
 * so short detection dropouts do not reset the pinch.
 */
const pinchTrackers = new Map<string, PinchTracker>();

/** One hand's pinch plus its point in screen pixels (already mirrored). */
interface HandPinch {
  key: string;
  pinch: Pinch;
  px: Vec2;
  /** Fingertips in screen pixels; null if the hand is not visible this frame. */
  tips: Vec2[] | null;
}

let nextHandId = 1;

/**
 * Match detected hands to trackers by wrist position (nearest to the previous frame) rather than
 * by the Left/Right label: MediaPipe sometimes swaps labels, which used to give one hand two trackers.
 */
function matchHands(res: HandLandmarkerResult): string[] {
  // Drop duplicates: two "hands" at almost the same spot are one hand.
  const wrists = res.landmarks.map((lm) => lm[LM.WRIST]);
  const keep = wrists.map(
    (w, i) => !wrists.some((o, j) => j < i && Math.hypot(w.x - o.x, w.y - o.y) < HAND_DUP_DIST),
  );

  const pairs: { i: number; key: string; d: number }[] = [];
  wrists.forEach((w, i) => {
    if (!keep[i]) return;
    for (const [key, t] of pinchTrackers) {
      const d = Math.hypot(w.x - t.wrist.x, w.y - t.wrist.y);
      if (d < HAND_MATCH_DIST) pairs.push({ i, key, d });
    }
  });
  pairs.sort((p, q) => p.d - q.d);

  const keys: string[] = wrists.map(() => "");
  const usedKeys = new Set<string>();
  for (const { i, key } of pairs) {
    if (keys[i] || usedKeys.has(key)) continue;
    keys[i] = key;
    usedKeys.add(key);
  }
  return keys.map((k, i) => (!keep[i] ? "" : k || `h${nextHandId++}`));
}

function processResult(
  res: HandLandmarkerResult,
  now: number,
): { states: HandState[]; hands: HandPinch[] } {
  const states: HandState[] = [];
  const keys = matchHands(res);
  const tipsByKey = new Map<string, Vec2[]>();

  res.landmarks.forEach((lm, i) => {
    const key = keys[i];
    if (!key) return; // duplicate
    const cat = res.handedness[i]?.[0];
    states.push(analyzeHand(res.worldLandmarks[i], cat?.categoryName ?? "", cat?.score ?? 0));
    let tracker = pinchTrackers.get(key);
    if (!tracker) pinchTrackers.set(key, (tracker = new PinchTracker()));
    tracker.update(lm, res.worldLandmarks[i], intrinsics, now);
    tipsByKey.set(
      key,
      TIPS.map((t) => ({ x: (1 - lm[t].x) * intrinsics.width, y: lm[t].y * intrinsics.height })),
    );
  });

  // Briefly lost hands keep taking part in gestures with their last state,
  // but the indicator is only drawn for hands visible in this frame.
  const hands: HandPinch[] = [];
  for (const [key, tracker] of pinchTrackers) {
    if (now - tracker.lastSeen > HAND_LOST_MS) {
      pinchTrackers.delete(key);
      continue;
    }
    const p = tracker.last;
    if (!p) continue;
    hands.push({
      key,
      pinch: p,
      px: { x: (1 - p.x) * intrinsics.width, y: p.y * intrinsics.height },
      tips: tipsByKey.get(key) ?? null,
    });
  }

  states.sort((a, b) => a.side.localeCompare(b.side));
  return { states, hands };
}

// ---------- Tool: draw with two hands, drag with one ----------
//
// - both hands pinched → a new string stretches between them; ends released near points snap to them;
// - one hand pinches on a point → drag it; released near another point → the two merge;
// - the second hand pinches during a drag → the drag is cancelled and a new string starts.

let lastBothPinchedAt = 0;
let bothPinchedSince = -1;
let lastCommitAt = -Infinity;
/** Which hand holds a point. */
let dragKey: string | null = null;
/** Whether each hand was pinched last frame: grabbing happens only at the moment of pinching, not by sweeping pinched fingers over a point. */
const wasActive = new Map<string, boolean>();

function updateTool(hands: HandPinch[], now: number) {
  const snap = snapPx();
  const active = hands.filter((h) => h.pinch.active && h.pinch.pos);
  const justPressed = active.filter((h) => !wasActive.get(h.key));
  wasActive.clear();
  for (const h of hands) wasActive.set(h.key, h.pinch.active);

  // --- Dragging ---
  if (lineScene.isDragging) {
    const holder = active.find((h) => h.key === dragKey);
    const other = active.find((h) => h.key !== dragKey);
    if (holder && other) {
      // The second hand joined: the user wants to draw a string, not drag.
      lineScene.cancelDrag();
      dragKey = null;
      bothPinchedSince = now;
    } else if (holder) {
      lineScene.dragTo(holder.px);
      lineScene.setHighlight([lineScene.grabbed, lineScene.dragSnap(snap)]);
      return;
    } else {
      lineScene.endDrag(snap);
      dragKey = null;
      updateLinesCount();
    }
  }

  // --- Drawing a string with two hands ---
  if (active.length === 2 && bothPinchedSince < 0) bothPinchedSince = now;
  if (active.length < 2 && !lineScene.hasPreview) bothPinchedSince = -1;

  if (active.length === 2) {
    // Sort ends by screen position so they do not swap between frames.
    const [a, b] = active.map((h) => lineScene.toScene(h.pinch.pos!)).sort((p, q) => p.x - q.x);
    if (!lineScene.hasPreview && now - lastCommitAt < RESUME_MS) {
      if (lineScene.resumeLastIfNear(a, b, RESUME_DIST_M)) updateLinesCount();
    }
    if (lineScene.hasPreview || now - bothPinchedSince >= START_HOLD_MS) {
      lineScene.updatePreview(a, b);
      lastBothPinchedAt = now;
    }
  } else if (lineScene.hasPreview && now - lastBothPinchedAt > RELEASE_GRACE_MS) {
    const added = lineScene.commitPreview(lineScene.previewLength >= MIN_LINE_M, snap);
    if (added) lastCommitAt = now;
    bothPinchedSince = -1;
    updateLinesCount();
  }

  if (lineScene.hasPreview) {
    lineScene.setHighlight(lineScene.previewSnaps(snap));
    return;
  }

  // --- One-hand grab ---
  if (active.length === 1 && justPressed.length === 1) {
    const h = justPressed[0];
    const target = lineScene.hitTest(h.px, snap);
    if (target) {
      lineScene.beginDrag(target, h.px);
      dragKey = h.key;
      lineScene.setHighlight([target]);
      return;
    }
  }

  // --- Highlight what would be grabbed ---
  const hover: (GrabTarget | null)[] = hands
    .filter((h) => !h.pinch.active)
    .map((h) => lineScene.hitTest(h.px, snap));
  lineScene.setHighlight(hover);
}

// ---------- Debugging (dev only) ----------

/** Event log for analysis: window.__events. */
function debugEvent(ev: Record<string, unknown>) {
  const w = window as unknown as { __events?: unknown[]; __t0?: number };
  w.__t0 ??= performance.now();
  (w.__events ??= []).push({ t: Math.round(performance.now() - w.__t0), ...ev });
  if (w.__events.length > 5000) w.__events.shift();
}
const lastPinchState = new Map<string, boolean>();
let lastRatioLog = 0;

// ---------- Strings: played with fingertips ----------

/** Which side of a string a finger was on: key "hand:finger|string" → ±1. */
const fingerSide = new Map<string, number>();
const fingerPrev = new Map<string, { p: Vec2; t: number }>();
const lastPluckAt = new Map<number, number>();
const ripples: { x: number; y: number; t: number; strength: number }[] = [];

function detectPlucks(hands: HandPinch[], now: number) {
  const W = intrinsics.width;
  const hyst = (PLUCK_HYST_PX_AT_1280 * W) / 1280;
  const strings = lineScene.strings();
  const live = new Set<string>();

  for (const h of hands) {
    if (!h.tips) continue;
    // A hand that is drawing or dragging a point does not pluck strings.
    const playing = !h.pinch.active && dragKey !== h.key && !lineScene.hasPreview;
    h.tips.forEach((p, i) => {
      const fk = `${h.key}:${i}`;
      live.add(fk);
      const prev = fingerPrev.get(fk);
      fingerPrev.set(fk, { p, t: now });
      const speed = prev
        ? (Math.hypot(p.x - prev.p.x, p.y - prev.p.y) / Math.max(1, now - prev.t)) * 1000
        : 0;

      for (const s of strings) {
        const dx = s.b.x - s.a.x;
        const dy = s.b.y - s.a.y;
        const len = Math.hypot(dx, dy);
        if (len < 1) continue;
        const u = ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / (len * len); // along the string, 0..1
        const d = ((p.x - s.a.x) * dy - (p.y - s.a.y) * dx) / len; // across the string, signed
        if (Math.abs(d) < hyst) continue; // finger is "on" the string: wait to see where it goes
        const sk = `${fk}|${s.id}`;
        const side = Math.sign(d);
        const before = fingerSide.get(sk);
        fingerSide.set(sk, side);
        if (u < 0.02 || u > 0.98) continue; // went around the end of the string: not a pluck
        if (before === undefined || before === side || !playing) continue;
        if (now - (lastPluckAt.get(s.id) ?? -Infinity) < PLUCK_COOLDOWN_MS) continue;

        lastPluckAt.set(s.id, now);
        if (import.meta.env.DEV) debugEvent({ e: "pluck", str: s.id, finger: i, speed: Math.round(speed), d: Math.round(d), u: +u.toFixed(2) });
        const note = noteForLength(len / W);
        const strength = Math.min(1, Math.max(0.15, ((speed / W) * 1280) / 2500));
        const pan = (((s.a.x + s.b.x) / 2 / W) * 2 - 1) * 0.8;
        synth.pluck(note.freq, strength, pan);
        lineScene.pluck(s.id, strength, u, note.freq, now);
        ripples.push({ x: s.a.x + dx * u, y: s.a.y + dy * u, t: now, strength });
      }
    });
  }

  // Forget fingers of lost hands, otherwise a hand reappearing on the other side would fake a pluck.
  for (const fk of [...fingerPrev.keys()]) {
    if (live.has(fk)) continue;
    fingerPrev.delete(fk);
    for (const sk of [...fingerSide.keys()]) if (sk.startsWith(`${fk}|`)) fingerSide.delete(sk);
  }
}

// ---------- Overlay (every frame) ----------

let latestHands: HandPinch[] = [];
/** Raw landmarks of the latest frame, for drawing the hand skeleton. */
let latestLandmarks: NormalizedLandmark[][] = [];
/** Hand skeleton overlay: the "Hand skeleton" checkbox, or S. */
const skeletonBox = document.querySelector<HTMLInputElement>("#skeleton")!;
let showSkeleton = skeletonBox.checked;
skeletonBox.addEventListener("change", () => (showSkeleton = skeletonBox.checked));
const FINGERTIPS = new Set([4, 8, 12, 16, 20]);

/** Bones and joints of every visible hand. Overlay coordinates are those of the unmirrored frame. */
function drawSkeleton() {
  const s = canvas.width / 640;
  const w = canvas.width;
  const h = canvas.height;
  for (const lm of latestLandmarks) {
    ctx.lineCap = "round";
    for (const [width, style] of [
      [7 * s, "rgba(120,200,255,0.25)"],
      [2.2 * s, "rgba(225,245,255,0.9)"],
    ] as const) {
      ctx.lineWidth = width;
      ctx.strokeStyle = style;
      ctx.beginPath();
      for (const { start, end } of HandLandmarker.HAND_CONNECTIONS) {
        ctx.moveTo(lm[start].x * w, lm[start].y * h);
        ctx.lineTo(lm[end].x * w, lm[end].y * h);
      }
      ctx.stroke();
    }
    lm.forEach((p, i) => {
      const tip = FINGERTIPS.has(i);
      ctx.fillStyle = tip ? "#ffd27a" : "#ffffff";
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, (tip ? 4.5 : 3) * s, 0, Math.PI * 2);
      ctx.fill();
    });
  }
}

/** The overlay is mirrored via CSS, so screen x is flipped back. */
const ovX = (x: number) => intrinsics.width - x;

function drawOverlay(now: number) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const s = canvas.width / 640;

  if (showSkeleton) drawSkeleton();
  for (const h of latestHands) if (h.tips) drawPinch(h.pinch);

  // Ripples at the pluck point
  for (let i = ripples.length - 1; i >= 0; i--) {
    const r = ripples[i];
    const k = (now - r.t) / 450;
    if (k >= 1) {
      ripples.splice(i, 1);
      continue;
    }
    ctx.strokeStyle = `rgba(255,255,255,${(1 - k) * (0.4 + 0.6 * r.strength)})`;
    ctx.lineWidth = 2.5 * s * (1 - k);
    ctx.beginPath();
    ctx.arc(ovX(r.x), r.y, (6 + 34 * k) * s, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Note label for every string
  ctx.font = `600 ${11 * s}px system-ui`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const str of lineScene.strings()) {
    const dx = str.b.x - str.a.x;
    const dy = str.b.y - str.a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) continue;
    const note = noteForLength(len / intrinsics.width);
    // Label slightly off the middle of the string
    const nx = -dy / len;
    const ny = dx / len;
    const off = ny > 0 ? -16 * s : 16 * s; // always above the string
    const x = (str.a.x + str.b.x) / 2 + nx * off;
    const y = (str.a.y + str.b.y) / 2 + ny * off;
    ctx.save();
    ctx.translate(ovX(x), y);
    ctx.scale(-1, 1);
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    const w = ctx.measureText(note.name).width + 10 * s;
    ctx.fillRect(-w / 2, -8 * s, w, 16 * s);
    ctx.fillStyle = "#fff";
    ctx.fillText(note.name, 0, 0);
    ctx.restore();
  }
}

async function main() {
  try {
    const [landmarker] = await Promise.all([createLandmarker(), savedCameraId().then(startCamera)]);
    statusEl.textContent = "Running";

    let lastVideoTime = -1;
    let frames = 0;
    let fpsTime = performance.now();
    let panelTime = 0;

    const loop = () => {
      const now = performance.now();
      if (video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;
        const res = landmarker.detectForVideo(video, now);
        const { states, hands } = processResult(res, now);
        latestHands = hands;
        latestLandmarks = res.landmarks;
        updateTool(hands, now);
        detectPlucks(hands, now);
        if (import.meta.env.DEV) {
          for (const h of hands) {
            if (lastPinchState.get(h.key) !== h.pinch.active) {
              lastPinchState.set(h.key, h.pinch.active);
              debugEvent({ e: h.pinch.active ? "press" : "release", hand: h.key, ratio: +h.pinch.ratio.toFixed(2), visible: !!h.tips });
            }
          }
          // ratio every ~100 ms: shows how far the fingers were from the threshold
          if (now - lastRatioLog > 100) {
            lastRatioLog = now;
            debugEvent({ e: "r", h: hands.map((h) => `${h.key}${h.pinch.active ? "*" : ""}${h.tips ? "" : "?"}:${h.pinch.ratio.toFixed(2)}/${h.pinch.hold.toFixed(2)}`).join(" ") });
          }
        }
        // Debugging: state is available from the console / Playwright as window.__md (dev only)
        if (import.meta.env.DEV) {
          (window as unknown as { __md: unknown }).__md = {
            hands: hands.map((h) => ({
              key: h.key,
              active: h.pinch.active,
              ratio: +h.pinch.ratio.toFixed(2),
              px: { x: Math.round(h.px.x), y: Math.round(h.px.y) },
            })),
            lines: lineScene.count,
            drawing: lineScene.hasPreview,
            grabbed: lineScene.grabbed,
          };
        }
        if (now - panelTime > 100) {
          renderPanel(states); // update the panel ~10 times/s to avoid DOM churn
          panelTime = now;
        }
        frames++;
      }
      // String animation and overlay run every display frame, not only on new camera frames
      lineScene.animate(now);
      lineScene.render();
      drawOverlay(now);

      if (now - fpsTime >= 1000) {
        statusEl.textContent = `${Math.round((frames * 1000) / (now - fpsTime))} FPS`;
        frames = 0;
        fpsTime = now;
      }
      requestAnimationFrame(loop);
    };
    loop();
  } catch (e) {
    console.error(e);
    statusEl.textContent = `Error: ${(e as Error).message}`;
  }
}

main();
