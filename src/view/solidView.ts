import * as THREE from 'three';
import type { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import type { SketchDocument } from '../model/document';
import { DEFAULT_STYLE, type ExtrusionEntity } from '../model/types';
import {
  evaluate, analyze, silhouettes, emptyMesh, extentAlong, throughAllLength,
  type SolidMesh, type MeshAnalysis, type ManifoldKernel,
} from '../geom/solid';
import { rayFaces, type Face } from '../geom/faces';
import { setThroughAllFar } from '../geom/entities';
import { sub3, norm3, type Vec2, type Vec3 } from '../geom/vec';
import type { Viewport } from './viewport';
import { makeSegments, type EntityView } from './entityView';

const EDGE_STYLE = { ...DEFAULT_STYLE, weight: 2 as const };

let kernelPromise: Promise<ManifoldKernel | null> | null = null;

/** Load the boolean kernel once (WebAssembly, ~1 MB), only when a solid first appears. */
export function loadKernel(): Promise<ManifoldKernel | null> {
  if (!kernelPromise) {
    kernelPromise = (async () => {
      try {
        const [{ default: Module }, { default: wasmUrl }] = await Promise.all([
          import('manifold-3d'),
          import('manifold-3d/manifold.wasm?url'),
        ]);
        const w = await Module({ locateFile: () => wasmUrl });
        w.setup();
        return w as unknown as ManifoldKernel;
      } catch (err) {
        console.error('Could not load the solid kernel; cuts are disabled', err);
        return null;
      }
    })();
  }
  return kernelPromise;
}

/**
 * Draws the evaluated solid: faces (by view style), crease edges, silhouettes
 * of curved faces, and hidden lines. Also offers face picking and a ghost
 * preview for the Extrude tool.
 */
export class SolidView {
  private group = new THREE.Group();
  private ghost = new THREE.Group();
  mesh: SolidMesh = emptyMesh();
  analysis: MeshAnalysis = { faces: [], creases: [], smooth: [] };
  /** Length used for "through all". */
  far = 1000;
  failed: string[] = [];
  private kernel: ManifoldKernel | null = null;
  private dirty = true;
  private camKey = '';
  private sil: LineSegments2[] = [];
  private listeners = new Set<() => void>();
  private faceMats: Record<'hidden' | 'shaded', THREE.Material>;

  constructor(private doc: SketchDocument, private vp: Viewport, private view: EntityView) {
    vp.scene.add(this.group, this.ghost);
    const common = { side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 };
    this.faceMats = {
      hidden: new THREE.MeshBasicMaterial({ color: 0xfbfcfd, ...common }),
      shaded: new THREE.MeshLambertMaterial({ color: 0xc7d2e2, flatShading: true, ...common }),
    };
    doc.subscribe((c) => {
      if (c.type === 'entities' || c.type === 'reset' || c.type === 'layers' || c.type === 'settings') this.dirty = true;
    });
    vp.onFrame(() => {
      if (this.dirty) this.rebuild();
      this.updateSilhouettes();
    });
    view.attachSolid(this);
  }

  /** Called after each rebuild. */
  onChange(fn: () => void) { this.listeners.add(fn); }

  features(): ExtrusionEntity[] {
    return this.doc.visibleEntities().filter((e): e is ExtrusionEntity => e.type === 'extrusion');
  }

  /** Re-evaluate now (normally done lazily on the next frame). */
  rebuild() {
    this.dirty = false;
    const feats = this.features();
    if (!this.kernel && feats.some((f) => f.closed && f.op !== 'surface')) {
      void loadKernel().then((k) => { if (k) { this.kernel = k; this.dirty = true; } });
    }
    this.far = throughAllLength(feats);
    setThroughAllFar(this.far);
    let res;
    try {
      res = evaluate(feats, this.kernel, this.far);
    } catch (err) {
      console.error('Solid evaluation failed', err);
      res = evaluate(feats, null, this.far);
    }
    this.mesh = res.mesh;
    this.failed = res.failed;
    this.analysis = analyze(this.mesh);
    this.draw();
    for (const fn of this.listeners) fn();
  }

  private clear(g: THREE.Group) {
    for (const c of [...g.children]) {
      g.remove(c);
      (c as THREE.Mesh).geometry?.dispose();
    }
  }

  private draw() {
    this.clear(this.group);
    this.sil = [];
    this.camKey = '';
    const style = this.doc.settings.viewStyle;
    if (!this.mesh.tris.length) return;
    if (style !== 'wire') {
      const g = meshGeometry(this.mesh);
      this.group.add(new THREE.Mesh(g, this.faceMats[style]));
    }
    const polys = this.analysis.creases.map(([a, b]) => [a, b]);
    this.group.add(makeSegments(polys, this.view.mats.get(EDGE_STYLE)));
    if (style === 'hidden') {
      const h = makeSegments(polys, this.view.mats.get(EDGE_STYLE, { hidden: true }));
      h.renderOrder = 5;
      this.group.add(h);
    }
  }

  private updateSilhouettes() {
    if (!this.analysis.smooth.length) return;
    const eye = this.vp.cameraPosition();
    const tgt = this.vp.target();
    const key = `${this.vp.isOrtho ? 'o' : 'p'}${eye.map((v) => v.toFixed(2)).join()}|${tgt.map((v) => v.toFixed(2)).join()}`;
    if (key === this.camKey) return;
    this.camKey = key;
    for (const l of this.sil) { this.group.remove(l); l.geometry.dispose(); }
    this.sil = [];
    const view = this.vp.isOrtho ? { dir: norm3(sub3(tgt, eye)) } : { eye };
    const segs = silhouettes(this.analysis.smooth, view).map(([a, b]) => [a, b]);
    if (!segs.length) return;
    const l = makeSegments(segs, this.view.mats.get(EDGE_STYLE));
    this.sil.push(l);
    this.group.add(l);
    if (this.doc.settings.viewStyle === 'hidden') {
      const h = makeSegments(segs, this.view.mats.get(EDGE_STYLE, { hidden: true }));
      h.renderOrder = 5;
      this.sil.push(h);
      this.group.add(h);
    }
  }

  // ── Queries ───────────────────────────────────────────────

  pickFace(px: Vec2): { face: Face; p: Vec3; t: number; normal: Vec3 } | null {
    if (this.dirty) this.rebuild();
    const r = this.vp.ray(px);
    return rayFaces(this.analysis.faces, r.origin, r.dir);
  }

  facesOf(id: string): Face[] {
    if (this.dirty) this.rebuild();
    return this.analysis.faces.filter((f) => f.owners?.includes(id));
  }

  /** Crease edges plus the outline of curved faces as seen from the current camera. */
  viewEdges(): [Vec3, Vec3][] {
    if (this.dirty) this.rebuild();
    const eye = this.vp.cameraPosition();
    const view = this.vp.isOrtho ? { dir: norm3(sub3(this.vp.target(), eye)) } : { eye };
    return [...this.analysis.creases, ...silhouettes(this.analysis.smooth, view)];
  }

  /** Extent of the whole solid along a direction. */
  extentAlong(d: Vec3): [number, number] | null {
    if (this.dirty) this.rebuild();
    return this.mesh.pos.length ? extentAlong(this.mesh, d) : null;
  }

  // ── Ghost preview ─────────────────────────────────────────

  /** Translucent preview of a solid (blue to add, red to cut). Null clears it. */
  setGhost(m: SolidMesh | null, kind: 'add' | 'cut' = 'add') {
    this.clear(this.ghost);
    if (!m || !m.tris.length) return;
    const color = kind === 'cut' ? 0xdc2626 : 0x2563eb;
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false, depthTest: false });
    const mesh = new THREE.Mesh(meshGeometry(m), mat);
    mesh.renderOrder = 20;
    this.ghost.add(mesh);
    const a = analyze(m);
    const lines = makeSegments(a.creases.map(([p, q]) => [p, q]), this.view.mats.get(EDGE_STYLE, { highlight: kind === 'cut' ? '#dc2626' : '#2563eb', preview: true }));
    lines.renderOrder = 21;
    this.ghost.add(lines);
  }
}

function meshGeometry(m: SolidMesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(m.pos, 3));
  g.setIndex(m.tris);
  const flat = g.toNonIndexed();
  g.dispose();
  flat.computeVertexNormals();
  return flat;
}
