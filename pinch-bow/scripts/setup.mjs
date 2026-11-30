// Prepares public/ after `npm install`:
//  - copies the MediaPipe WASM runtime, so the app does not depend on a CDN;
//  - downloads the hand landmark model if it is missing.
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";

cpSync("node_modules/@mediapipe/tasks-vision/wasm", "public/wasm", { recursive: true });
console.log("mediapipe wasm -> public/wasm");

const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const MODEL_PATH = "public/models/hand_landmarker.task";

if (!existsSync(MODEL_PATH)) {
  mkdirSync("public/models", { recursive: true });
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`Failed to download the model: HTTP ${res.status}`);
  writeFileSync(MODEL_PATH, Buffer.from(await res.arrayBuffer()));
  console.log(`hand landmark model -> ${MODEL_PATH}`);
}
