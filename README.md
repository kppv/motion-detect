# motion-detect

Experiments with hand and motion tracking in the browser. Everything runs locally on the webcam
feed — no server-side processing.

**Live demos:** https://kppv.github.io/motion-detect/

## Projects

| Project | Description |
| --- | --- |
| [pinch-bow](pinch-bow/) ([play](https://kppv.github.io/motion-detect/pinch-bow/)) | A physics game: stretch a bowstring between your hands, pinch it, pull back and knock down towers of wood, stone and glass. MediaPipe hand tracking, planck.js, Canvas 2D, Web Audio. |
| [hand-strings](hand-strings/) ([live](https://kppv.github.io/motion-detect/hand-strings/)) | Draw glowing strings in the air with pinch gestures and play them with your fingertips. MediaPipe hand tracking, Three.js, Web Audio. |

| [hand-cursor](hand-cursor/) | A macOS menu bar app: move the system pointer with your hand, pinch to click and drag. Swift, Apple Vision. Native, not a web demo. |

![Pinch Bow](site/img/pinch-bow-hit.jpg)

Each project is self-contained: `cd` into its folder, then `npm install && npm run dev`
(for hand-cursor: `./scripts/bundle.sh`, see its README).

## Deployment

Pushing to `main` builds every project and publishes it to GitHub Pages under its own sub-path
(see [.github/workflows/pages.yml](.github/workflows/pages.yml)); `site/` holds the landing page
and its preview images.

## License

[MIT](LICENSE)
