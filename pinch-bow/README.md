# Pinch Bow

A physics game you play with your hands: stretch a bowstring between them, pinch it, pull back and
shoot at towers of wood, stone and glass. Shatter every crystal to clear the level. Runs in the
browser on your webcam feed; the video itself is never shown, only your thumb and index fingertips.

**Play:** https://kppv.github.io/motion-detect/pinch-bow/

![Aiming at the pyramid](../site/img/pinch-bow-aim.jpg)

## Getting started

```bash
npm install   # also copies the MediaPipe WASM runtime and downloads the hand model into public/
npm run dev   # http://localhost:5173
```

Camera access only works on `localhost` or over HTTPS. Add `?nocamera` to the URL to play with the
mouse only. Sound is on by default but starts after the first click or key press (a browser rule).

## How to play

| Gesture | Action |
| --- | --- |
| Pinch thumb + index on **both hands**, pull them apart, open one hand | A bowstring appears and a bow grows around it. The wider the stretch, the bigger and stronger the bow |
| Pinch the string near the glowing orb with **one hand** | Grab the string |
| Pull back | Aim: the bow bends, dots show the trajectory |
| Open your fingers | Shoot |
| Pinch over a button | Press it |

Keys: **B** new bow · **R** restart level · **N** next level · **H** hide the help panel.
The mouse works like a one-hand pinch: drag to make a string, drag the string to shoot.

## How it works

- **Hand tracking** — MediaPipe `HandLandmarker`, two hands, matched to trackers by wrist position.
- **Pinch detection** (`src/gestures.ts`) — thumb-to-index distance divided by palm size, both in 3D
  and in the image. A rotated hand makes the 3D estimate unreliable, so a press is also accepted when
  the fingertips almost touch in the image, and holding uses the smaller of the two. Smoothing,
  hysteresis and debouncing on top.
- **Physics** (`src/physics.ts`) — [planck.js](https://piqnt.com/planck.js/) (a Box2D port). Contact
  impulses damage blocks and crystals; each material has its own density, friction and strength.
- **Rendering** — Canvas 2D: pre-rendered dusk landscape, a tapered wooden bow, particles, shockwaves,
  screen shake and slow motion on the last crystal.
- **Sound** (`src/audio.ts`) — every effect is synthesized with Web Audio (no samples).

## Project structure

| Path | Purpose |
| --- | --- |
| `src/main.ts` | Bootstrap, HUD, mouse, pinching buttons, main loop |
| `src/game.ts` | Game state: building the bow, aiming, shooting, levels, scoring, drawing |
| `src/hands.ts` | Webcam + MediaPipe → hands with pinch state, in screen coordinates |
| `src/gestures.ts`, `src/pinch-measure.ts` | Pinch detection |
| `src/physics.ts` | planck.js world, materials, hits |
| `src/levels.ts` | Level layouts |
| `src/bow.ts` | Bow, string and projectile drawing |
| `src/fx.ts` | Particles, rings, score popups, screen shake |
| `src/background.ts` | Sky, clouds, mountains, ground |
| `src/audio.ts` | Sound effects |
| `src/view.ts` | Screen ↔ world mapping, centered play field |

## Tuning

- Pinch thresholds and timings — top of `src/gestures.ts`.
- Launch speed, grab radius, bow size limits — top of `src/game.ts`.
- Materials — `MATERIALS` in `src/physics.ts`; levels — `src/levels.ts`.

## Debugging

In dev mode the page exposes `window.__game`, `window.__hands` (pinch trackers with their measured
distances) and `window.__mouse` for inspection from the console or Playwright.
