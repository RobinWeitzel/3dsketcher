import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Vec2, Vec3 } from '../geom/vec';
import { Frame, frameNormal } from '../geom/frame';

export interface Ray { origin: Vec3; dir: Vec3 }

const v3 = (p: Vec3) => new THREE.Vector3(p[0], p[1], p[2]);
const arr = (v: THREE.Vector3): Vec3 => [v.x, v.y, v.z];

/** Renderer, cameras, orbit controls and screen ↔ world helpers. Units: mm. */
export class Viewport {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly persp: THREE.PerspectiveCamera;
  readonly ortho: THREE.OrthographicCamera;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  readonly controls: OrbitControls;
  width = 1;
  height = 1;

  private frameCbs: (() => void)[] = [];
  private resizeCbs: ((w: number, h: number) => void)[] = [];
  private anim: { t0: number; dur: number; fromPos: THREE.Vector3; toPos: THREE.Vector3; fromT: THREE.Vector3; toT: THREE.Vector3 } | null = null;

  constructor(readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0xf4f5f7);
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.touchAction = 'none';

    this.persp = new THREE.PerspectiveCamera(45, 1, 1, 1e5);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -1e5, 1e5);
    this.camera = this.persp;
    this.persp.position.set(320, 260, 420);

    this.controls = new OrbitControls(this.persp, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.zoomToCursor = true;
    // Pen/mouse-left never orbits: pen is for drawing. Mouse: right = orbit, middle = pan.
    this.controls.mouseButtons = { LEFT: null as unknown as THREE.MOUSE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.controls.minDistance = 5;
    this.controls.maxDistance = 20000;
    this.controls.target.set(0, 0, 0);
    this.controls.update();

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  get canvas(): HTMLCanvasElement { return this.renderer.domElement; }
  get isOrtho(): boolean { return this.camera === this.ortho; }

  onFrame(cb: () => void): void { this.frameCbs.push(cb); }
  onResize(cb: (w: number, h: number) => void): void { this.resizeCbs.push(cb); cb(this.width, this.height); }

  private resize(): void {
    const r = this.container.getBoundingClientRect();
    this.width = Math.max(1, r.width);
    this.height = Math.max(1, r.height);
    this.renderer.setSize(this.width, this.height);
    this.persp.aspect = this.width / this.height;
    this.persp.updateProjectionMatrix();
    this.updateOrthoFrustum();
    for (const cb of this.resizeCbs) cb(this.width, this.height);
  }

  private updateOrthoFrustum(): void {
    const h = this.orthoHeight;
    const w = h * (this.width / this.height);
    this.ortho.left = -w / 2; this.ortho.right = w / 2;
    this.ortho.top = h / 2; this.ortho.bottom = -h / 2;
    this.ortho.updateProjectionMatrix();
  }

  private orthoHeight = 500;

  private tick(): void {
    if (this.anim) {
      const k = Math.min(1, (performance.now() - this.anim.t0) / this.anim.dur);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      this.camera.position.lerpVectors(this.anim.fromPos, this.anim.toPos, e);
      this.controls.target.lerpVectors(this.anim.fromT, this.anim.toT, e);
      if (k >= 1) this.anim = null;
    }
    this.controls.update();
    for (const cb of this.frameCbs) cb();
    this.renderer.render(this.scene, this.camera);
  }

  // ── Screen ↔ world ─────────────────────────────────────────

  /** Pointer client coords → canvas-local px. */
  local(clientX: number, clientY: number): Vec2 {
    const r = this.canvas.getBoundingClientRect();
    return [clientX - r.left, clientY - r.top];
  }

  ray(px: Vec2): Ray {
    const ndc = new THREE.Vector2((px[0] / this.width) * 2 - 1, -(px[1] / this.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    return { origin: arr(rc.ray.origin), dir: arr(rc.ray.direction) };
  }

  /** World → canvas px. Null when behind the camera. */
  project(p: Vec3): Vec2 | null {
    const v = v3(p).project(this.camera);
    if (v.z > 1 || v.z < -1) return null;
    return [((v.x + 1) / 2) * this.width, ((1 - v.y) / 2) * this.height];
  }

  /** World units per screen pixel at a point. */
  unitsPerPx(p: Vec3): number {
    if (this.isOrtho) return (this.ortho.top - this.ortho.bottom) / this.ortho.zoom / this.height;
    const d = v3(p).sub(this.persp.position).dot(this.persp.getWorldDirection(new THREE.Vector3()));
    return (2 * Math.max(d, 1) * Math.tan((this.persp.fov * Math.PI) / 360)) / this.height;
  }

  cameraPosition(): Vec3 { return arr(this.camera.position); }
  target(): Vec3 { return arr(this.controls.target); }

  // ── Camera moves ───────────────────────────────────────────

  animateTo(pos: Vec3, target: Vec3, dur = 380): void {
    this.anim = {
      t0: performance.now(), dur,
      fromPos: this.camera.position.clone(), toPos: v3(pos),
      fromT: this.controls.target.clone(), toT: v3(target),
    };
  }

  /** Face the plane head-on, keeping the current viewing distance. */
  lookAtPlane(f: Frame): void {
    const n = v3(frameNormal(f));
    const o = v3(f.origin);
    const t = this.controls.target.clone();
    // Target: current target projected onto the plane.
    const target = t.clone().sub(n.clone().multiplyScalar(t.clone().sub(o).dot(n)));
    const side = this.camera.position.clone().sub(target).dot(n) >= 0 ? 1 : -1;
    const dist = Math.max(this.camera.position.distanceTo(this.controls.target), 50);
    const dir = n.clone().multiplyScalar(side);
    // OrbitControls is Y-up: nudge exact top/bottom views so the screen-up is the plane's +v.
    if (Math.abs(dir.y) > 0.9999) {
      const v = v3(f.y);
      dir.add(v.multiplyScalar(-1e-4 * side)).normalize();
    }
    this.animateTo(arr(target.clone().add(dir.multiplyScalar(dist))), arr(target));
  }

  viewIso(): void {
    const t = this.controls.target.clone();
    const dist = Math.max(this.camera.position.distanceTo(t), 100);
    const dir = new THREE.Vector3(0.55, 0.5, 0.67).normalize();
    this.animateTo(arr(t.clone().add(dir.multiplyScalar(dist))), arr(t));
  }

  setOrtho(on: boolean): void {
    if (on === this.isOrtho) return;
    const target = this.controls.target.clone();
    if (on) {
      const d = this.persp.position.distanceTo(target);
      this.orthoHeight = 2 * d * Math.tan((this.persp.fov * Math.PI) / 360);
      this.ortho.position.copy(this.persp.position);
      this.ortho.quaternion.copy(this.persp.quaternion);
      this.ortho.zoom = 1;
      this.updateOrthoFrustum();
      this.camera = this.ortho;
    } else {
      const h = this.orthoHeight / this.ortho.zoom;
      const d = h / (2 * Math.tan((this.persp.fov * Math.PI) / 360));
      const dir = this.ortho.position.clone().sub(target).normalize();
      this.persp.position.copy(target.clone().add(dir.multiplyScalar(d)));
      this.camera = this.persp;
    }
    this.controls.object = this.camera;
    this.controls.update();
  }

  serializeCamera() {
    return {
      position: arr(this.camera.position), target: arr(this.controls.target),
      ortho: this.isOrtho, zoom: this.ortho.zoom, orthoHeight: this.orthoHeight,
    };
  }

  restoreCamera(c: ReturnType<Viewport['serializeCamera']>): void {
    this.setOrtho(false);
    this.persp.position.set(...c.position);
    this.controls.target.set(...c.target);
    this.controls.update();
    if (c.ortho) {
      this.setOrtho(true);
      this.ortho.zoom = c.zoom;
      this.ortho.updateProjectionMatrix();
    }
  }
}
