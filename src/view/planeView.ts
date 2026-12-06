import * as THREE from 'three';
import type { SketchDocument } from '../model/document';
import { frameNormal, to2D } from '../geom/frame';
import type { Viewport } from './viewport';

const VERT = /* glsl */ `
  uniform vec2 uCenter;
  uniform float uFade;
  varying vec2 vLocal;
  void main() {
    // The quad is unit-sized; place it in plane coordinates around the view centre.
    vLocal = position.xy * uFade * 2.0 + uCenter;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(vLocal, 0.0, 1.0);
  }
`;

// Anti-aliased grid computed per pixel: robust at grazing angles and fades
// out with distance from the view centre.
const FRAG = /* glsl */ `
  uniform float uStep;
  uniform vec2 uCenter;
  uniform float uFade;
  varying vec2 vLocal;

  float gridLine(vec2 p, float s) {
    vec2 q = p / s;
    vec2 w = fwidth(q);
    vec2 g = abs(fract(q - 0.5) - 0.5) / max(w, vec2(1e-6));
    return 1.0 - min(min(g.x, g.y), 1.0);
  }

  float axisLine(float v) {
    float w = fwidth(v);
    return 1.0 - min(abs(v) / max(w * 1.2, 1e-6), 1.0);
  }

  void main() {
    float fade = 1.0 - smoothstep(uFade * 0.45, uFade, length(vLocal - uCenter));
    float minor = gridLine(vLocal, uStep);
    float major = gridLine(vLocal, uStep * 5.0);
    float ax = axisLine(vLocal.y);
    float ay = axisLine(vLocal.x);

    vec3 col = vec3(0.58, 0.64, 0.72);
    float a = minor * 0.15;
    if (major * 0.38 > a) { a = major * 0.38; col = vec3(0.39, 0.45, 0.55); }
    if (ax > 0.0) { col = mix(col, vec3(0.86, 0.2, 0.2), ax); a = max(a, ax * 0.85); }
    if (ay > 0.0) { col = mix(col, vec3(0.15, 0.6, 0.25), ay); a = max(a, ay * 0.85); }

    // Faint fill so the plane reads as a surface.
    vec3 fill = vec3(0.23, 0.51, 0.96);
    float fa = 0.045;
    float outA = a + fa * (1.0 - a);
    vec3 outC = (col * a + fill * fa * (1.0 - a)) / max(outA, 1e-6);
    gl_FragColor = vec4(outC, outA * fade);
  }
`;

/** Draws the active work plane: a faint fill, an adaptive mm grid and its axes. */
export class PlaneView {
  private group = new THREE.Group();
  private mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  private shownStep = 0;

  constructor(private doc: SketchDocument, private vp: Viewport) {
    vp.scene.add(this.group);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { uStep: { value: 10 }, uCenter: { value: new THREE.Vector2() }, uFade: { value: 1000 } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      extensions: { derivatives: true } as never,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.mat);
    this.mesh.renderOrder = -1;
    this.mesh.frustumCulled = false;
    this.group.add(this.mesh);

    // World origin marker (small XYZ tripod) so you always know where 0,0,0 is.
    const tg = new THREE.BufferGeometry();
    const L = 20;
    tg.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, L, 0, 0, 0, 0, 0, 0, L, 0, 0, 0, 0, 0, 0, L], 3));
    tg.setAttribute('color', new THREE.Float32BufferAttribute([0.9, 0.2, 0.2, 0.9, 0.2, 0.2, 0.2, 0.7, 0.2, 0.2, 0.7, 0.2, 0.2, 0.4, 0.95, 0.2, 0.4, 0.95], 3));
    vp.scene.add(new THREE.LineSegments(tg, new THREE.LineBasicMaterial({ vertexColors: true })));

    doc.subscribe((c) => {
      if (c.type === 'plane' || c.type === 'reset' || c.type === 'settings') this.place();
    });
    vp.onFrame(() => this.adapt());
    this.place();
  }

  private place() {
    const f = this.doc.activePlane;
    const n = frameNormal(f);
    const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(...f.x), new THREE.Vector3(...f.y), new THREE.Vector3(...n));
    m.setPosition(...f.origin);
    this.group.matrixAutoUpdate = false;
    this.group.matrix.copy(m);
    this.group.matrixWorldNeedsUpdate = true;
    this.adapt();
  }

  /** Follow the camera: centre the quad under the view and pick a readable grid density. */
  private adapt() {
    const f = this.doc.activePlane;
    const target = this.vp.target();
    const c = to2D(f, target);
    const upp = this.vp.unitsPerPx(target);
    let step = this.doc.settings.gridStep;
    while (step / upp < 9) step *= 5;
    const dist = Math.hypot(...this.vp.cameraPosition().map((v, i) => v - target[i]) as [number, number, number]);
    const fade = Math.max(dist * 1.6, upp * Math.max(this.vp.width, this.vp.height) * 0.75);
    this.mat.uniforms.uCenter.value.set(c[0], c[1]);
    this.mat.uniforms.uFade.value = fade;
    this.mat.uniforms.uStep.value = step;
    this.shownStep = step;
  }

  /** The grid step actually drawn (after zoom adaptation). */
  get visibleStep(): number { return this.shownStep; }
}
