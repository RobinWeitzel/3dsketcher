import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { SketchDocument, Change } from '../model/document';
import type { Entity, Shape, Style } from '../model/types';
import { sampleShape } from '../geom/curves';
import { Frame, to3D, planeDistance, frameNormal } from '../geom/frame';
import { dot3, sub3, type Vec3 } from '../geom/vec';
import type { Viewport } from './viewport';

const WEIGHT_PX: Record<number, number> = { 1: 1.4, 2: 2.4, 3: 3.8 };

/** Shared LineMaterial cache keyed by visual state. */
class Materials {
  private cache = new Map<string, LineMaterial>();
  private w = 1;
  private h = 1;

  get(style: Style, opts: { faded?: boolean; highlight?: string; preview?: boolean } = {}): LineMaterial {
    const color = opts.highlight ?? style.color;
    const key = `${color}|${style.weight}|${style.kind}|${opts.faded ? 1 : 0}|${opts.preview ? 1 : 0}`;
    let m = this.cache.get(key);
    if (!m) {
      const construction = style.kind === 'construction';
      m = new LineMaterial({
        color: new THREE.Color(color).getHex(),
        linewidth: construction ? 1.2 : WEIGHT_PX[style.weight] ?? 2.4,
        dashed: construction,
        dashSize: 4,
        gapSize: 3,
        transparent: true,
        opacity: (opts.faded ? 0.22 : 1) * (construction ? 0.7 : 1) * (opts.preview ? 0.85 : 1),
        depthWrite: !opts.faded,
        worldUnits: false,
      });
      m.resolution.set(this.w, this.h);
      this.cache.set(key, m);
    }
    return m;
  }

  resize(w: number, h: number) {
    this.w = w; this.h = h;
    for (const m of this.cache.values()) m.resolution.set(w, h);
  }
}

function positions(plane: Frame, pts: [number, number][]): number[] {
  const out: number[] = [];
  for (const p of pts) out.push(...to3D(plane, p));
  return out;
}

function makeLine(plane: Frame, shape: Shape, mat: LineMaterial): Line2 {
  const g = new LineGeometry();
  const pts = sampleShape(shape);
  g.setPositions(positions(plane, pts.length >= 2 ? pts : [pts[0], pts[0]]));
  const l = new Line2(g, mat);
  l.computeLineDistances();
  return l;
}

interface Item { e: Entity; obj: Line2; min: number; max: number; pts3: Vec3[] }

/**
 * Keeps three.js objects in sync with the document. Geometry behind the
 * active plane (seen from the camera) is faded, so you can focus on the
 * slice you are drawing on.
 */
export class EntityView {
  readonly group = new THREE.Group();
  private previewGroup = new THREE.Group();
  private items = new Map<string, Item>();
  private mats = new Materials();
  private highlights = new Map<string, string>();
  private lastSide = 0;
  private dirty = true;

  constructor(private doc: SketchDocument, private vp: Viewport) {
    vp.scene.add(this.group, this.previewGroup);
    vp.onResize((w, h) => this.mats.resize(w, h));
    doc.subscribe((c) => this.onChange(c));
    vp.onFrame(() => this.updateFading());
    this.rebuild();
  }

  private onChange(c: Change) {
    if (c.type === 'entities') {
      for (const e of c.removed) this.remove(e.id);
      for (const e of [...c.added, ...c.updated]) { this.remove(e.id); this.add(e); }
      this.dirty = true;
    } else if (c.type === 'reset' || c.type === 'layers') {
      this.rebuild();
    } else if (c.type === 'plane') {
      this.recomputeDistances();
    }
  }

  private rebuild() {
    for (const id of [...this.items.keys()]) this.remove(id);
    for (const e of this.doc.entities.values()) this.add(e);
    this.dirty = true;
  }

  private add(e: Entity) {
    const obj = makeLine(e.plane, e, this.mats.get(e.style));
    obj.visible = this.doc.isVisible(e);
    obj.userData.id = e.id;
    const pts3 = sampleShape(e).map((p) => to3D(e.plane, p));
    const item: Item = { e, obj, min: 0, max: 0, pts3 };
    this.computeDistance(item);
    this.items.set(e.id, item);
    this.group.add(obj);
  }

  private remove(id: string) {
    const it = this.items.get(id);
    if (!it) return;
    this.group.remove(it.obj);
    it.obj.geometry.dispose();
    this.items.delete(id);
  }

  private computeDistance(it: Item) {
    const f = this.doc.activePlane;
    let min = Infinity, max = -Infinity;
    for (const p of it.pts3) {
      const d = planeDistance(f, p);
      if (d < min) min = d;
      if (d > max) max = d;
    }
    it.min = min; it.max = max;
  }

  private recomputeDistances() {
    for (const it of this.items.values()) this.computeDistance(it);
    this.dirty = true;
  }

  private updateFading() {
    const f = this.doc.activePlane;
    const camSide = dot3(sub3(this.vp.cameraPosition(), f.origin), frameNormal(f)) >= 0 ? 1 : -1;
    if (camSide === this.lastSide && !this.dirty) return;
    this.lastSide = camSide;
    this.dirty = false;
    const eps = 0.5;
    for (const it of this.items.values()) {
      const behind = camSide > 0 ? it.max < -eps : it.min > eps;
      it.obj.material = this.mats.get(it.e.style, { faded: behind, highlight: this.highlights.get(it.e.id) });
    }
  }

  setHighlight(ids: Map<string, string>) {
    this.highlights = ids;
    this.dirty = true;
  }

  /** Screen-space hit test: nearest visible entity within tolPx. */
  pick(screen: [number, number], tolPx: number): Entity | null {
    let best: Entity | null = null;
    let bd = tolPx;
    for (const it of this.items.values()) {
      if (!it.obj.visible) continue;
      let prev: [number, number] | null = null;
      for (const p of it.pts3) {
        const s = this.vp.project(p);
        if (s && prev) {
          const d = segDist(screen, prev, s);
          if (d < bd) { bd = d; best = it.e; }
        } else if (s && it.pts3.length === 1) {
          const d = Math.hypot(s[0] - screen[0], s[1] - screen[1]);
          if (d < bd) { bd = d; best = it.e; }
        }
        prev = s;
      }
    }
    return best;
  }

  // ── Preview (shape being drawn, live ink) ──────────────────

  setPreview(items: { plane: Frame; shape: Shape; style: Style }[]) {
    this.clearPreview();
    for (const it of items) {
      const l = makeLine(it.plane, it.shape, this.mats.get(it.style, { preview: true }));
      l.renderOrder = 10;
      this.previewGroup.add(l);
    }
  }

  clearPreview() {
    for (const c of [...this.previewGroup.children]) {
      this.previewGroup.remove(c);
      (c as Line2).geometry.dispose();
    }
  }
}

function segDist(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
