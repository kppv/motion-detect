# motion-detect

Experiments with hand and motion tracking in the browser. Everything runs locally on the webcam
feed — no server-side processing.

**Live demos:** https://kppv.github.io/motion-detect/

## Projects

| Project | Description |
| --- | --- |
| [hand-strings](hand-strings/) ([live](https://kppv.github.io/motion-detect/hand-strings/)) | Draw glowing strings in the air with pinch gestures and play them with your fingertips. MediaPipe hand tracking, Three.js, Web Audio. |

Each project is self-contained: `cd` into its folder, then `npm install && npm run dev`.

## Deployment

Pushing to `main` builds every project and publishes it to GitHub Pages under its own sub-path
(see [.github/workflows/pages.yml](.github/workflows/pages.yml)); `site/` holds the landing page.

## License

[MIT](LICENSE)
