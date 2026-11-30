import "./style.css";
import { Sfx } from "./audio";
import { Game, type Pointer } from "./game";
import { HandInput } from "./hands";
import { View } from "./view";

const canvas = document.querySelector<HTMLCanvasElement>("#game")!;
const ctx = canvas.getContext("2d")!;
/** Finger indicators live on their own canvas above every panel and button. */
const pointerCanvas = document.querySelector<HTMLCanvasElement>("#pointers")!;
const pointerCtx = pointerCanvas.getContext("2d")!;
const video = document.querySelector<HTMLVideoElement>("#video")!;
const $ = (sel: string) => document.querySelector<HTMLElement>(sel)!;

const view = new View();
const sfx = new Sfx();
const hands = new HandInput(video);

// ---------- HUD ----------

const scoreEl = $("#score");
const bannerEl = $("#banner");
let shownScore = 0;
let targetScore = 0;

const game = new Game(view, sfx, {
  level: (i, name) => ($("#level").textContent = `Level ${i + 1} · ${name}`),
  score: (v) => {
    if (v > targetScore) {
      scoreEl.classList.remove("bump");
      void scoreEl.offsetWidth; // restart the animation
      scoreEl.classList.add("bump");
    }
    targetScore = v;
  },
  shots: (left, total) => {
    const el = $("#shots");
    el.replaceChildren(
      ...Array.from({ length: total }, (_, i) => {
        const d = document.createElement("div");
        d.className = "shot-icon" + (i >= left ? " used" : "");
        return d;
      }),
    );
  },
  banner: (title, sub = "") => {
    bannerEl.querySelector(".banner-title")!.textContent = title;
    bannerEl.querySelector(".banner-sub")!.textContent = sub;
    bannerEl.classList.remove("show");
    void bannerEl.offsetWidth;
    bannerEl.classList.add("show");
  },
  hint: (text) => ($("#hint").textContent = text),
  step: (step) => {
    document.querySelectorAll<HTMLElement>(".legend-body li").forEach((li) => {
      li.classList.toggle("current", li.dataset.step === step);
    });
  },
});

// ---------- Sound ----------

const soundBtn = $("#sound");
function setSound(on: boolean): void {
  if (on) sfx.enable();
  else sfx.disable();
  soundBtn.textContent = on ? "🔊" : "🔇";
}
soundBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  setSound(!sfx.enabled);
});
// Sound is on by default. Browsers keep audio suspended until a real user gesture
// (a pinch does not count), so the first click or key press resumes it.
setSound(true);
const resumeAudio = () => {
  if (sfx.enabled) sfx.enable();
  window.removeEventListener("pointerdown", resumeAudio, true);
  window.removeEventListener("keydown", resumeAudio, true);
};
window.addEventListener("pointerdown", resumeAudio, true);
window.addEventListener("keydown", resumeAudio, true);

// ---------- Controls ----------

$("#new-bow").addEventListener("click", () => game.resetBow());

// How-to-play legend: collapsible, the choice is remembered.
const legend = $("#legend");
const LEGEND_KEY = "pinch-bow:legend-collapsed";
function setLegend(collapsed: boolean): void {
  legend.classList.toggle("collapsed", collapsed);
  $("#legend-toggle").textContent = collapsed ? "Show" : "Hide";
  localStorage.setItem(LEGEND_KEY, collapsed ? "1" : "0");
}
setLegend(localStorage.getItem(LEGEND_KEY) === "1");
$("#legend-toggle").addEventListener("click", () => setLegend(!legend.classList.contains("collapsed")));
$("#restart").addEventListener("click", () => game.restartLevel());

const statusEl = $("#status");

window.addEventListener("keydown", (e) => {
  if (e.code === "KeyH") setLegend(!legend.classList.contains("collapsed"));
  if (e.code === "KeyB") game.resetBow();
  if (e.code === "KeyR") game.restartLevel();
  if (e.code === "KeyN") game.nextLevel();
});

// The mouse works like a one-hand pinch: press, drag, release.
const mouse = { down: false, x: 0, y: 0, inside: false };
canvas.addEventListener("pointerdown", (e) => {
  mouse.down = true;
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  mouse.inside = true;
});
canvas.addEventListener("pointerup", () => (mouse.down = false));
canvas.addEventListener("pointercancel", () => (mouse.down = false));

// ---------- Pinching UI buttons ----------

/** Extra margin (CSS px) around a button that still counts as a hit: hand tracking is not pixel-precise. */
const BUTTON_SLOP = 14;
/** Hands whose current pinch pressed a button: the game does not see that pinch. */
const uiPinches = new Set<string>();
const wasPinched = new Map<string, boolean>();

function buttonAt(x: number, y: number): HTMLButtonElement | null {
  for (const b of document.querySelectorAll<HTMLButtonElement>("button")) {
    if (!b.offsetParent) continue; // hidden
    const r = b.getBoundingClientRect();
    if (x > r.left - BUTTON_SLOP && x < r.right + BUTTON_SLOP && y > r.top - BUTTON_SLOP && y < r.bottom + BUTTON_SLOP) {
      return b;
    }
  }
  return null;
}

/** Highlights buttons under pinch points and clicks them on a pinch. */
function pinchButtons(): void {
  const hovered = new Set<HTMLButtonElement>();
  for (const h of hands.hands) {
    const x = h.pinch.x * window.innerWidth;
    const y = h.pinch.y * window.innerHeight;
    const btn = h.visible ? buttonAt(x, y) : null;
    if (btn) hovered.add(btn);
    const pressed = h.pinched && !wasPinched.get(h.key);
    if (pressed && btn) {
      uiPinches.add(h.key);
      btn.click();
      btn.classList.remove("pinch-click");
      void btn.offsetWidth; // restart the animation
      btn.classList.add("pinch-click");
    }
    if (!h.pinched) uiPinches.delete(h.key);
    wasPinched.set(h.key, h.pinched);
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>("button")) {
    b.classList.toggle("pinch-hover", hovered.has(b));
  }
}

/** The legend fades out when a pinch, the cursor or the bow gets under it. */
function fadeLegend(): void {
  const r = legend.getBoundingClientRect();
  // a point aiming at the Hide button does not fade the panel it is trying to press
  const inside = (x: number, y: number) =>
    x > r.left && x < r.right && y > r.top && y < r.bottom && !buttonAt(x, y);
  const points = hands.hands.map((h) => ({ x: h.pinch.x * window.innerWidth, y: h.pinch.y * window.innerHeight }));
  if (mouse.inside) points.push({ x: mouse.x, y: mouse.y });
  const bow = game.bow;
  if (bow) {
    const top = view.toScreen(bow.tips().top);
    points.push({ x: top.x / view.dpr, y: top.y / view.dpr }, { x: (top.x + bow.len * 0.3 * view.s) / view.dpr, y: top.y / view.dpr });
  }
  legend.classList.toggle("faded", points.some((p) => inside(p.x, p.y)));
}

function pointers(): Pointer[] {
  const out: Pointer[] = hands.hands.map((h) => ({
    key: h.key,
    isMouse: false,
    visible: h.visible,
    pinched: h.pinched && !uiPinches.has(h.key),
    closeness: h.closeness,
    pos: view.fromNormalized(h.pinch),
    tips: h.tips.map((t) => view.fromNormalized(t)),
  }));
  out.push({
    key: "mouse",
    isMouse: true,
    visible: mouse.inside,
    pinched: mouse.down,
    closeness: mouse.down ? 1 : 0,
    pos: view.fromClient(mouse.x, mouse.y),
    tips: [],
  });
  return out;
}

// ---------- Main loop ----------

function resize(): void {
  view.resize(canvas);
  pointerCanvas.width = canvas.width;
  pointerCanvas.height = canvas.height;
  game.resize();
}
window.addEventListener("resize", resize);
resize();
game.start();

let last = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  hands.update(now);
  pinchButtons();
  fadeLegend();
  game.update(dt, pointers());
  game.render(ctx, pointerCtx, dt);
  if (shownScore !== targetScore) {
    shownScore += Math.ceil((targetScore - shownScore) * 0.2) || (targetScore < shownScore ? -1 : 0);
    if (targetScore < shownScore && shownScore - targetScore < 5) shownScore = targetScore;
    scoreEl.textContent = String(shownScore);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ?nocamera skips the webcam entirely (mouse only).
if (new URLSearchParams(location.search).has("nocamera")) {
  statusEl.textContent = "Mouse mode: the camera is off.";
} else {
  hands
    .start()
    .then(() => (statusEl.textContent = ""))
    .catch((e) => {
      console.error(e);
      statusEl.textContent = `Camera unavailable (${(e as Error).message}). You can still play with the mouse.`;
    });
}

if (import.meta.env.DEV) Object.assign(window, { __game: game, __mouse: mouse, __hands: hands });
