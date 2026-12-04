# Hand Strings

Draw glowing strings in the air with your hands and play them with your fingertips — right in the
browser, using your webcam. No server: hand tracking runs locally with MediaPipe (WASM + WebGL),
rendering uses Three.js and sound is synthesized with Web Audio.

**Try it:** https://kppv.github.io/motion-detect/hand-strings/

## Getting started

```bash
npm install   # also copies the MediaPipe WASM runtime and downloads the hand model into public/
npm run dev   # http://localhost:5173
```

Camera access only works on `localhost` or over HTTPS. Sound is on by default (the **Sound** button
mutes it), but the browser only lets it play after the first click or key press on the page.

## How to use

| Gesture | Action |
| --- | --- |
| Pinch thumb + index on **both hands**, move hands apart | A new string stretches between the pinches |
| Release either hand | The string stays; ends released near existing points snap to them |
| Pinch on a point with **one hand** | Drag the point; drop it onto another point to merge them |
| Swipe any fingertip across a string (open hand) | Pluck it: sound, vibration, ripple |

- Shorter strings play higher notes. Notes snap to the major pentatonic scale, so any combination sounds consonant.
- A faster swipe plucks louder and brighter. Strings are panned by their position in the frame.
- Keys: **Z** — undo, **C** — clear, **S** (or the **Hand skeleton** checkbox) — show / hide the hand skeleton.

## How it works

- **Hand tracking** — MediaPipe `HandLandmarker`, 21 landmarks per hand, up to two hands.
- **Pinch detection** (`src/gestures.ts`) — thumb-to-index distance normalized by palm size, with
  hysteresis, smoothing and debouncing. Pressing is strict; holding is tolerant to hand tilt (it also
  considers the image-space distance, since occluded fingertips stay close in the image).
- **Hand identity** — hands are matched to trackers by wrist position rather than MediaPipe's
  Left/Right label, which occasionally flips.
- **Strings** (`src/scene.ts`) — a graph of vertices and edges rendered with Three.js `Line2`.
  Vibration is a sum of string harmonics: it starts as a triangle at the pluck point and smooths into a sine.
- **Sound** (`src/audio.ts`) — Karplus–Strong plucked-string synthesis with a small convolution reverb.
- **Depth** (`src/camera-model.ts`) — the hand's distance to the camera can be estimated by fitting
  the metric world landmarks to their image projection (least squares). It is implemented but
  disabled (`USE_DEPTH = false`), so strings currently lie in the screen plane.

## Project structure

| Path | Purpose |
| --- | --- |
| `src/main.ts` | Camera, detection loop, gestures, plucking, overlay |
| `src/gestures.ts` | Pinch tracking |
| `src/scene.ts` | Three.js scene: strings, vertices, dragging, undo, vibration |
| `src/audio.ts` | String synthesizer |
| `src/music.ts` | String length → note |
| `src/camera-model.ts` | Camera intrinsics and hand depth estimation |
| `src/fingers.ts` | Landmark indices and per-finger extended/bent state |
| `scripts/setup.mjs` | Post-install: copies the WASM runtime and downloads the model |

## Tuning

- Pinch thresholds and timings — `PINCH_ON`, `PINCH_OFF`, `PRESS_MS`, `RELEASE_MS` in `src/gestures.ts`.
- Grab/snap radius, pluck sensitivity, hand-loss tolerance — constants at the top of `src/main.ts`.
- Scale and reference pitch — `src/music.ts`; timbre and reverb — `src/audio.ts`.

## Debugging

In dev mode the page exposes `window.__md` (current hand and pinch state) and `window.__events`
(log of pinch presses/releases, ratio samples and plucks) for inspection from the console or Playwright.
