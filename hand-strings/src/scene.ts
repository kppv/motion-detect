import * as THREE from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { USE_DEPTH, type Intrinsics, type Vec3 } from "./camera-model";

/**
 * Line widths in pixels of a 1280-wide frame (scaled to the actual resolution).
 * Pixels rather than meters: in world-unit mode the shader builds segment joints in 3D
 * at slightly different depths, which shows up as bright "beads" on the glow of a bent string.
 */
const CORE_WIDTH_PX = 7;
const GLOW_WIDTH_PX = 24;
const VERTEX_RADIUS = 0.007;

export type Vec2 = { x: number; y: number };

/** String vibration after a pluck. */
const VIB_SEGMENTS = 32; // number of segments a vibrating string is split into
const VIB_MODES = 6; // number of harmonics summed
const VIB_DECAY_S = 0.9; // decay time of the fundamental (higher modes decay faster)
const VIB_MAX_AMP_M = 0.012; // maximum amplitude, meters (~20 pixels)

interface Vibration {
  start: number;
  amp: number;
  /** Where the string was plucked, 0..1 along its length. */
  at: number;
  /** Visible oscillation frequency, Hz (the real audio frequency is too fast to see). */
  fv: number;
}

/** Glowing segment: a soft halo plus a bright core. */
class GlowLine {
  readonly group = new THREE.Group();
  private glow: Line2;
  private core: Line2;
  private glowMat: LineMaterial;

  constructor(
    readonly color: THREE.Color,
    resolution: THREE.Vector2,
  ) {
    const k = resolution.x / 1280;
    const glowMat = new LineMaterial({
      color: color.getHex(),
      linewidth: GLOW_WIDTH_PX * k,
      transparent: true,
      opacity: 0.3,
      blending: THREE.AdditiveBlending,
      // Write depth and only pass strictly closer fragments: overlaps of neighbouring segments
      // of a bent string (all at the same depth) are not drawn twice and do not create bright "beads".
      depthWrite: true,
      depthFunc: THREE.LessDepth,
    });
    const coreMat = new LineMaterial({
      color: color.clone().lerp(new THREE.Color("#fff"), 0.5).getHex(),
      linewidth: CORE_WIDTH_PX * k,
    });
    glowMat.resolution = resolution;
    coreMat.resolution = resolution;
    this.glowMat = glowMat;
    this.glow = new Line2(new LineGeometry(), glowMat);
    this.core = new Line2(new LineGeometry(), coreMat);
    this.group.add(this.glow, this.core);
  }

  setEnds(a: THREE.Vector3, b: THREE.Vector3) {
    this.setPositions([a.x, a.y, a.z, b.x, b.y, b.z]);
  }

  /** Polyline: [x0, y0, z0, x1, y1, z1, ...] */
  setPositions(pos: number[]) {
    for (const line of [this.glow, this.core]) {
      // Recreate the geometry: LineGeometry.setPositions allocates new buffers every time anyway.
      line.geometry.dispose();
      line.geometry = new LineGeometry().setPositions(pos);
    }
  }

  /** 0 = normal glow, 1 = flash (right after a pluck). */
  set flash(k: number) {
    this.glowMat.opacity = 0.3 + 0.6 * k;
  }

  dispose() {
    for (const line of [this.glow, this.core]) {
      line.geometry.dispose();
      line.material.dispose();
    }
  }
}

interface Vertex {
  id: number;
  pos: THREE.Vector3;
  mesh: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
}

interface Edge {
  id: number;
  a: number;
  b: number;
  line: GlowLine;
  vib: Vibration | null;
}

/** Drawing state, used for undo. */
interface Snapshot {
  vertices: { id: number; x: number; y: number; z: number }[];
  edges: { id: number; a: number; b: number; color: number }[];
}

export type GrabTarget = { kind: "vertex"; id: number };

interface DragState {
  target: GrabTarget;
  /** Offset (pixels) from the grab point to the vertex, so it does not jump to the fingers. */
  offset: Vec2;
}

const vertexColor = new THREE.Color("#ffffff");
const hoverColor = new THREE.Color("#ffe14d");

/**
 * The drawing: vertices and the strings between them (a graph).
 * The Three.js camera sits where the webcam is, with the same field of view,
 * so drawn points line up with the fingers in the video.
 * All "screen" coordinates here are video frame pixels, already mirrored.
 */
export class LineScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.01, 50);
  private controls: OrbitControls | null = null;
  private resolution = new THREE.Vector2(1, 1);
  private width = 1;
  private height = 1;

  private vertices = new Map<number, Vertex>();
  private edges = new Map<number, Edge>();
  private nextId = 1;
  private vertexGeo = new THREE.SphereGeometry(VERTEX_RADIUS, 16, 12);

  private preview: { line: GlowLine; a: THREE.Vector3; b: THREE.Vector3 } | null = null;
  private drag: DragState | null = null;
  private history: Snapshot[] = [];
  /** The last created string, so it can be resumed if the pinch drops for a moment. */
  private lastCommit: { a: THREE.Vector3; b: THREE.Vector3; color: THREE.Color } | null = null;
  private hue = Math.random();

  /** Called when the user orbits the scene or resets the view. */
  onViewChange: (fromCamera: boolean) => void = () => {};

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setPixelRatio(window.devicePixelRatio);

    if (!USE_DEPTH) return; // no point orbiting the scene in 2D mode

    const controls = new OrbitControls(this.camera, canvas);
    controls.target.set(0, 0, -0.6);
    controls.update();
    controls.saveState();
    controls.addEventListener("change", () => {
      this.render();
      this.onViewChange(this.isCameraView);
    });
    this.controls = controls;

    const grid = new THREE.GridHelper(2, 20, 0x666666, 0x333333);
    grid.position.set(0, -0.35, -0.8);
    grid.name = "grid";
    this.scene.add(grid);
  }

  // ---------- Camera and coordinates ----------

  setSize(k: Intrinsics) {
    this.width = k.width;
    this.height = k.height;
    this.renderer.setSize(k.width, k.height, false);
    this.camera.fov = k.vfovDeg;
    this.camera.aspect = k.width / k.height;
    this.camera.updateProjectionMatrix();
    this.renderer.getDrawingBufferSize(this.resolution);
    this.render();
  }

  get isCameraView() {
    return this.camera.position.lengthSq() < 1e-6;
  }

  resetView() {
    this.controls?.reset();
  }

  /** Camera-space point (OpenCV: x right, y down, z forward) → scene (the video is mirrored, so x is flipped). */
  toScene(p: Vec3): THREE.Vector3 {
    return new THREE.Vector3(-p.x, -p.y, -p.z);
  }

  /** Scene point → frame pixels on screen. */
  toScreen(p: THREE.Vector3): Vec2 {
    const v = p.clone().project(this.camera);
    return { x: ((v.x + 1) / 2) * this.width, y: ((1 - v.y) / 2) * this.height };
  }

  /** Screen pixels → scene point at the same depth (z) as depthOf. */
  private fromScreen(px: Vec2, depthOf: THREE.Vector3): THREE.Vector3 {
    const ndc = new THREE.Vector3((px.x / this.width) * 2 - 1, 1 - (px.y / this.height) * 2, 0.5);
    const dir = ndc.unproject(this.camera).sub(this.camera.position).normalize();
    const t = (depthOf.z - this.camera.position.z) / dir.z;
    return this.camera.position.clone().addScaledVector(dir, t);
  }

  // ---------- Hit testing under the fingers ----------

  nearestVertex(px: Vec2, maxPx: number, exclude?: number): number | null {
    let best: number | null = null;
    let bestD = maxPx;
    for (const v of this.vertices.values()) {
      if (v.id === exclude) continue;
      const s = this.toScreen(v.pos);
      const d = Math.hypot(s.x - px.x, s.y - px.y);
      if (d <= bestD) {
        bestD = d;
        best = v.id;
      }
    }
    return best;
  }

  /** What gets grabbed when pinching here (vertices only; strings are not dragged by the middle). */
  hitTest(px: Vec2, maxPx: number): GrabTarget | null {
    const v = this.nearestVertex(px, maxPx);
    return v === null ? null : { kind: "vertex", id: v };
  }

  /** Highlight what the fingers are hovering over (call every frame). */
  setHighlight(targets: (GrabTarget | null)[]) {
    const vs = new Set<number>();
    for (const t of targets) if (t) vs.add(t.id);
    for (const v of this.vertices.values()) {
      const on = vs.has(v.id);
      v.mesh.material.color.copy(on ? hoverColor : vertexColor);
      v.mesh.scale.setScalar(on ? 1.7 : 1);
    }
  }

  // ---------- Drawing a new string ----------

  get hasPreview() {
    return this.preview !== null;
  }

  get previewLength() {
    return this.preview ? this.preview.a.distanceTo(this.preview.b) : 0;
  }

  updatePreview(a: THREE.Vector3, b: THREE.Vector3, color?: THREE.Color) {
    if (!this.preview) {
      this.hue = (this.hue + 0.13) % 1;
      const c = color ?? new THREE.Color().setHSL(this.hue, 0.9, 0.55);
      const line = new GlowLine(c, this.resolution);
      this.scene.add(line.group);
      this.preview = { line, a: new THREE.Vector3(), b: new THREE.Vector3() };
    }
    this.preview.a.copy(a);
    this.preview.b.copy(b);
    this.preview.line.setEnds(a, b);
  }

  /** Vertices the ends of the string being drawn will snap to (for highlighting). */
  previewSnaps(snapPx: number): (GrabTarget | null)[] {
    if (!this.preview) return [];
    return [this.preview.a, this.preview.b].map((p) => {
      const id = this.nearestVertex(this.toScreen(p), snapPx);
      return id === null ? null : { kind: "vertex", id };
    });
  }

  /**
   * Commit the string being drawn. Ends close to existing vertices snap to them.
   * Returns true if the string was added.
   */
  commitPreview(keep: boolean, snapPx: number): boolean {
    const p = this.preview;
    if (!p) return false;
    this.scene.remove(p.line.group);
    this.preview = null;
    if (!keep) {
      p.line.dispose();
      return false;
    }

    const snapA = this.nearestVertex(this.toScreen(p.a), snapPx);
    let snapB = this.nearestVertex(this.toScreen(p.b), snapPx);
    if (snapB !== null && snapB === snapA) snapB = null; // both ends on the same vertex: the second one does not snap
    if (snapA !== null && snapB !== null && this.edgeBetween(snapA, snapB)) {
      p.line.dispose(); // this string already exists
      return false;
    }

    this.pushHistory();
    const a = snapA ?? this.addVertex(p.a);
    const b = snapB ?? this.addVertex(p.b);
    this.addEdge(a, b, p.line);
    this.lastCommit = { a: p.a.clone(), b: p.b.clone(), color: p.line.color };
    return true;
  }

  /**
   * If the string just created had ends near a and b, undo its creation and keep drawing
   * (the pinch dropped for a moment rather than ending).
   */
  resumeLastIfNear(a: THREE.Vector3, b: THREE.Vector3, maxDist: number): boolean {
    const last = this.lastCommit;
    if (!last || this.preview) return false;
    const near = (p: THREE.Vector3, q: THREE.Vector3) => p.distanceTo(q) <= maxDist;
    if (!((near(last.a, a) && near(last.b, b)) || (near(last.a, b) && near(last.b, a)))) {
      return false;
    }
    this.undo();
    this.updatePreview(a, b, last.color);
    return true;
  }

  // ---------- Dragging ----------

  get isDragging() {
    return this.drag !== null;
  }

  beginDrag(target: GrabTarget, px: Vec2) {
    this.pushHistory();
    const s = this.toScreen(this.vertices.get(target.id)!.pos);
    this.drag = { target, offset: { x: s.x - px.x, y: s.y - px.y } };
  }

  dragTo(px: Vec2) {
    if (!this.drag) return;
    const { target, offset } = this.drag;
    const v = this.vertices.get(target.id)!;
    v.pos.copy(this.fromScreen({ x: px.x + offset.x, y: px.y + offset.y }, v.pos));
    v.mesh.position.copy(v.pos);
    this.updateEdgesOf(v.id);
  }

  /** What to highlight while dragging: the vertex the dragged one will merge into. */
  dragSnap(snapPx: number): GrabTarget | null {
    if (!this.drag) return null;
    const v = this.vertices.get(this.drag.target.id)!;
    const id = this.nearestVertex(this.toScreen(v.pos), snapPx, v.id);
    return id === null ? null : { kind: "vertex", id };
  }

  /** Released: if the dragged vertex is near another one, merge them. */
  endDrag(snapPx: number) {
    const target = this.dragSnap(snapPx);
    if (target && this.drag) this.mergeVertex(this.drag.target.id, target.id);
    this.drag = null;
    this.lastCommit = null;
  }

  /** Cancel the drag and restore everything. */
  cancelDrag() {
    if (!this.drag) return;
    this.drag = null;
    this.undo();
  }

  get grabbed(): GrabTarget | null {
    return this.drag?.target ?? null;
  }

  // ---------- Undo, clear ----------

  get count() {
    return this.edges.size;
  }

  undo() {
    const snap = this.history.pop();
    if (snap) this.restore(snap);
    this.lastCommit = null;
    this.render();
  }

  clear() {
    if (this.edges.size === 0) return;
    this.pushHistory();
    this.restore({ vertices: [], edges: [] });
    this.lastCommit = null;
    this.render();
  }

  // ---------- Strings ----------

  /** All strings in screen pixels, to find which one a finger touched. */
  strings(): { id: number; a: Vec2; b: Vec2 }[] {
    return [...this.edges.values()].map((e) => ({
      id: e.id,
      a: this.toScreen(this.vertices.get(e.a)!.pos),
      b: this.toScreen(this.vertices.get(e.b)!.pos),
    }));
  }

  /**
   * Pluck a string: starts the vibration animation.
   * @param strength 0..1, @param at pluck position along the string 0..1, @param freq audio frequency
   */
  pluck(id: number, strength: number, at: number, freq: number, now: number) {
    const e = this.edges.get(id);
    if (!e) return;
    e.vib = {
      start: now,
      amp: VIB_MAX_AMP_M * (0.3 + 0.7 * strength),
      at: Math.min(0.95, Math.max(0.05, at)),
      // The visible frequency grows with pitch but stays slow enough to see
      fv: Math.min(18, Math.max(6, freq / 25)),
    };
  }

  /** Update vibrating strings; call every frame before render(). */
  animate(now: number) {
    for (const e of this.edges.values()) {
      const vib = e.vib;
      if (!vib) continue;
      const a = this.vertices.get(e.a)!.pos;
      const b = this.vertices.get(e.b)!.pos;
      const t = (now - vib.start) / 1000;
      const env = Math.exp(-t / VIB_DECAY_S);
      if (env < 0.02) {
        e.vib = null;
        e.line.setEnds(a, b);
        e.line.flash = 0;
        continue;
      }
      e.line.flash = Math.exp(-t / 0.25);

      // A plucked string is a sum of harmonics: it starts as a triangle peaking at the pluck point,
      // higher harmonics decay faster, and the string smooths out into a sine.
      const dir = b.clone().sub(a);
      const perp = dir.clone().cross(new THREE.Vector3(0, 0, 1)).normalize();
      const coef: number[] = [];
      let norm = 0;
      for (let n = 1; n <= VIB_MODES; n++) {
        const c = Math.sin(n * Math.PI * vib.at) / (n * n);
        norm += c * Math.sin(n * Math.PI * vib.at);
        coef.push(c * Math.cos(2 * Math.PI * n * vib.fv * t) * Math.exp((-t * n) / VIB_DECAY_S));
      }
      const scale = vib.amp / (norm || 1);

      const pos: number[] = [];
      for (let i = 0; i <= VIB_SEGMENTS; i++) {
        const u = i / VIB_SEGMENTS;
        let d = 0;
        for (let n = 1; n <= VIB_MODES; n++) d += coef[n - 1] * Math.sin(n * Math.PI * u);
        const p = a.clone().addScaledVector(dir, u).addScaledVector(perp, d * scale);
        pos.push(p.x, p.y, p.z);
      }
      e.line.setPositions(pos);
    }
  }

  render() {
    const grid = this.scene.getObjectByName("grid");
    if (grid) grid.visible = !this.isCameraView;
    this.renderer.render(this.scene, this.camera);
  }

  // ---------- Graph internals ----------

  private addVertex(pos: THREE.Vector3, id = this.nextId++): number {
    const mesh = new THREE.Mesh(this.vertexGeo, new THREE.MeshBasicMaterial({ color: vertexColor }));
    mesh.position.copy(pos);
    this.scene.add(mesh);
    this.vertices.set(id, { id, pos: pos.clone(), mesh });
    return id;
  }

  private addEdge(a: number, b: number, line: GlowLine, id = this.nextId++) {
    line.setEnds(this.vertices.get(a)!.pos, this.vertices.get(b)!.pos);
    this.scene.add(line.group);
    this.edges.set(id, { id, a, b, line, vib: null });
  }

  private edgeBetween(a: number, b: number): Edge | undefined {
    for (const e of this.edges.values()) {
      if ((e.a === a && e.b === b) || (e.a === b && e.b === a)) return e;
    }
    return undefined;
  }

  private updateEdgesOf(vertexId: number) {
    for (const e of this.edges.values()) {
      if (e.a === vertexId || e.b === vertexId) {
        e.line.setEnds(this.vertices.get(e.a)!.pos, this.vertices.get(e.b)!.pos);
      }
    }
  }

  /** Replace vertex `from` with `into` in all strings; drop degenerate and duplicate strings. */
  private mergeVertex(from: number, into: number) {
    for (const e of [...this.edges.values()]) {
      if (e.a === from) e.a = into;
      if (e.b === from) e.b = into;
      if (e.a === e.b || this.countEdgesBetween(e.a, e.b) > 1) this.removeEdge(e.id);
    }
    this.removeVertex(from);
    this.updateEdgesOf(into);
  }

  private countEdgesBetween(a: number, b: number) {
    let n = 0;
    for (const e of this.edges.values()) {
      if ((e.a === a && e.b === b) || (e.a === b && e.b === a)) n++;
    }
    return n;
  }

  private removeEdge(id: number) {
    const e = this.edges.get(id);
    if (!e) return;
    this.scene.remove(e.line.group);
    e.line.dispose();
    this.edges.delete(id);
  }

  private removeVertex(id: number) {
    const v = this.vertices.get(id);
    if (!v) return;
    this.scene.remove(v.mesh);
    v.mesh.material.dispose();
    this.vertices.delete(id);
  }

  private pushHistory() {
    this.history.push({
      vertices: [...this.vertices.values()].map((v) => ({ id: v.id, ...v.pos })),
      edges: [...this.edges.values()].map((e) => ({
        id: e.id,
        a: e.a,
        b: e.b,
        color: e.line.color.getHex(),
      })),
    });
    if (this.history.length > 200) this.history.shift();
  }

  private restore(snap: Snapshot) {
    for (const id of [...this.edges.keys()]) this.removeEdge(id);
    for (const id of [...this.vertices.keys()]) this.removeVertex(id);
    for (const v of snap.vertices) this.addVertex(new THREE.Vector3(v.x, v.y, v.z), v.id);
    for (const e of snap.edges) {
      this.addEdge(e.a, e.b, new GlowLine(new THREE.Color(e.color), this.resolution), e.id);
    }
  }
}
