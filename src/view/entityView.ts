import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { SketchDocument, Change } from '../model/document';
import { isDimension, type Entity, type Shape, type Style } from '../model/types';
import { dimGraphics } from '../geom/dims';
import { expand, strokes } from '../geom/entities';
import { Frame, to3D, planeDistance, frameNormal } from '../geom/frame';
import { dot3, sub3, add3, scale3, type Vec2, type Vec3 } from '../geom/vec';
import { entityFaces, rayFaces, type Face } from '../geom/faces';
import type { Viewport } from './viewport';
import type { Overlay, OverlayLabel } from './overlay';

const WEIGHT_PX: Record<number, number> = { 1: 1.4, 2: 2.4, 3: 3.8 };
const DIM_COLOR = '#475569';

interface MatOpts { faded?: boolean; highlight?: string; preview?: boolean; hidden?: boolean; dim?: boolean }

/** Shared LineMaterial cache keyed by visual state. Dashes are sized in screen pixels. */
export class Materials {
  private cache = new Map<string, LineMaterial>();
  private w = 1;
  private h = 1;
  private dashScale = 1;

  get(style: Style, o: MatOpts = {}): LineMaterial {
    const color = o.highlight ?? (o.dim ? DIM_COLOR : style.color);
    const kind = o.hidden ? 'hidden' : o.dim ? 'dim' : style.kind;
    const key = `${color}|${style.weight}|${kind}|${o.faded ? 1 : 0}|${o.preview ? 1 : 0}`;
    let m = this.cache.get(key);
    if (!m) {
      const dashed = kind === 'construction' || kind === 'center' || kind === 'hidden';
      const width = kind === 'dim' ? 1.1 : kind === 'hidden' ? 1.1 : kind === 'construction' || kind === 'center' ? 1.2 : WEIGHT_PX[style.weight] ?? 2.4;
      const [dash, gap] = kind === 'center' ? [16, 4] : kind === 'hidden' ? [5, 4] : [7, 5];
      m = new LineMaterial({
        color: new THREE.Color(color).getHex(),
        linewidth: width,
        dashed,
        dashSize: dash,
        gapSize: gap,
        dashScale: this.dashScale,
        transparent: true,
        opacity: (o.faded ? 0.22 : 1) * (kind === 'construction' ? 0.7 : 1) * (o.preview ? 0.85 : 1) * (kind === 'hidden' ? 0.45 : 1),
        depthWrite: false,
        worldUnits: false,
      });
      if (kind === 'hidden') m.depthFunc = THREE.GreaterDepth;
      m.resolution.set(this.w, this.h);
      this.cache.set(key, m);
    }
    return m;
  }

  resize(w: number, h: number) {
    this.w = w; this.h = h;
    for (const m of this.cache.values()) m.resolution.set(w, h);
  }

  /** Keep dash lengths constant on screen: 1 world unit = 1/upp px. */
  setUnitsPerPx(upp: number) {
    const s = 1 / Math.max(upp, 1e-6);
    if (Math.abs(s - this.dashScale) / s < 0.02) return;
    this.dashScale = s;
    for (const m of this.cache.values()) if (m.dashed) m.dashScale = s;
  }
}

/** Segment pairs (flat xyz array) for a set of 3D polylines. */
function segmentPositions(polys: Vec3[][]): number[] {
  const out: number[] = [];
  for (const pl of polys) {
    for (let i = 1; i < pl.length; i++) out.push(...pl[i - 1], ...pl[i]);
  }
  if (out.length === 0) out.push(0, 0, 0, 0, 0, 0);
  return out;
}

export function makeSegments(polys: Vec3[][], mat: LineMaterial): LineSegments2 {
  const g = new LineSegmentsGeometry();
  g.setPositions(segmentPositions(polys));
  const l = new LineSegments2(g, mat);
  l.computeLineDistances();
  return l;
}

/** 3D polylines making up an entity (including extrusion edges). */
export function entityPolylines(e: Entity): Vec3[][] {
  const out: Vec3[][] = [];
  for (const part of expand(e)) for (const pl of strokes(part)) out.push(pl.map((p) => to3D(part.plane, p)));
  return out;
}

interface Item {
  e: Entity;
  group: THREE.Group;
  edges: LineSegments2;
  hidden: LineSegments2 | null;
  polys: Vec3[][];
  /** Straight 3D edges (lines, polyline sides, extrusion edges). */
  segs: [Vec3, Vec3][];
  /** Faces for snapping the work plane. */
  solidFaces: Face[];
  min: number;
  max: number;
}

/**
 * Keeps three.js objects in sync with the document. Geometry behind the
 * active plane (seen from the camera) is faded, so you can focus on the
 * slice you are drawing on. Solids are drawn by SolidView; here an extrusion
 * only has its outline, shown while highlighted (selected), and sketch curves
 * used by an extrusion are hidden (they are part of the solid's drawing).
 */
export class EntityView {
  readonly group = new THREE.Group();
  private previewGroup = new THREE.Group();
  private items = new Map<string, Item>();
  readonly mats = new Materials();
  /** Sketch curves used by extrusions. */
  private consumed = new Set<string>();
  /** Used curves shown anyway (Select ▸ Edit profile). */
  private revealed = new Set<string>();
  private solid: { pickFace(px: Vec2): { face: Face; p: Vec3; t: number; normal: Vec3 } | null; facesOf(id: string): Face[] } | null = null;
  private highlights = new Map<string, string>();
  private lastSide = 0;
  private dirty = true;

  constructor(private doc: SketchDocument, private vp: Viewport, private overlay: Overlay) {
    vp.scene.add(this.group, this.previewGroup);
    vp.scene.add(new THREE.HemisphereLight(0xffffff, 0x8090a0, 1.6));
    const dl = new THREE.DirectionalLight(0xffffff, 1.4);
    dl.position.set(0.5, 1, 0.8);
    vp.scene.add(dl);
    vp.onResize((w, h) => this.mats.resize(w, h));
    doc.subscribe((c) => this.onChange(c));
    vp.onFrame(() => {
      this.mats.setUnitsPerPx(vp.unitsPerPx(vp.target()));
      this.updateFading();
    });
    this.rebuild();
  }

  private onChange(c: Change) {
    if (c.type === 'entities') {
      for (const e of c.removed) this.remove(e.id);
      for (const e of [...c.added, ...c.updated]) { this.remove(e.id); this.add(e); }
      if ([...c.added, ...c.removed, ...c.updated].some((e) => e.type === 'extrusion')) this.updateConsumed();
      this.dirty = true;
      this.publishLabels();
    } else if (c.type === 'reset' || c.type === 'layers' || c.type === 'settings') {
      this.rebuild();
    } else if (c.type === 'plane') {
      for (const it of this.items.values()) this.computeDistance(it);
      this.dirty = true;
    }
  }

  private rebuild() {
    for (const id of [...this.items.keys()]) this.remove(id);
    for (const e of this.doc.entities.values()) this.add(e);
    this.updateConsumed();
    this.dirty = true;
    this.publishLabels();
  }

  private add(e: Entity) {
    const polys = entityPolylines(e);
    const group = new THREE.Group();
    group.visible = this.shown(e);
    const edges = makeSegments(polys, this.mats.get(e.style, { dim: isDimension(e) }));
    edges.userData.id = e.id;
    group.add(edges);
    const viewStyle = this.doc.settings.viewStyle;
    let hidden: LineSegments2 | null = null;
    const feature = e.type === 'extrusion';
    if (feature) { edges.visible = false; edges.renderOrder = 8; }
    if (viewStyle === 'hidden' && !isDimension(e) && !feature) {
      hidden = makeSegments(polys, this.mats.get(e.style, { hidden: true }));
      hidden.renderOrder = 5;
      group.add(hidden);
    }
    const item: Item = { e, group, edges, hidden, polys, segs: straightEdges(e), solidFaces: entityFaces(e), min: 0, max: 0 };
    this.computeDistance(item);
    this.items.set(e.id, item);
    this.group.add(group);
  }

  private remove(id: string) {
    const it = this.items.get(id);
    if (!it) return;
    this.group.remove(it.group);
    it.edges.geometry.dispose();
    it.hidden?.geometry.dispose();
    this.items.delete(id);
  }

  private computeDistance(it: Item) {
    const f = this.doc.activePlane;
    let min = Infinity, max = -Infinity;
    for (const pl of it.polys) for (const p of pl) {
      const d = planeDistance(f, p);
      if (d < min) min = d;
      if (d > max) max = d;
    }
    it.min = min; it.max = max;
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
      const hl = this.highlights.get(it.e.id);
      if (it.e.type === 'extrusion') {
        it.edges.material = this.mats.get({ ...it.e.style, weight: 3 }, { highlight: hl ?? '#2563eb' });
        it.edges.visible = !!hl;
        continue;
      }
      it.edges.material = this.mats.get(it.e.style, { faded: behind, highlight: hl, dim: isDimension(it.e) });
    }
  }

  /** Dimension texts go to the overlay as persistent labels. */
  private publishLabels() {
    const labels: OverlayLabel[] = [];
    for (const it of this.items.values()) {
      if (!it.group.visible) continue;
      const g = dimGraphics(it.e);
      if (g) labels.push({ at: to3D(it.e.plane, g.label), text: g.text, dx: 0, dy: 0, dim: true });
    }
    this.overlay.setStatic(labels);
  }

  private updateConsumed() {
    const next = new Set<string>();
    for (const e of this.doc.entities.values()) if (e.type === 'extrusion') for (const s of e.sources) next.add(s);
    this.consumed = next;
    for (const it of this.items.values()) it.group.visible = this.shown(it.e);
    this.dirty = true;
  }

  private shown(e: Entity): boolean {
    return this.doc.isVisible(e) && (!this.consumed.has(e.id) || this.revealed.has(e.id));
  }

  /** Is this sketch curve part of an extrusion? */
  isConsumed(id: string): boolean { return this.consumed.has(id); }

  /** Show used sketch curves (e.g. to edit an extrusion's profile); empty to hide them again. */
  reveal(ids: Iterable<string>) {
    this.revealed = new Set(ids);
    for (const it of this.items.values()) it.group.visible = this.shown(it.e);
    this.dirty = true;
  }

  attachSolid(s: EntityView['solid']) { this.solid = s; }

  setHighlight(ids: Map<string, string>) {
    this.highlights = ids;
    this.dirty = true;
  }

  /** Screen-space hit test: nearest visible entity within tolPx. */
  pick(screen: [number, number], tolPx: number, filter?: (e: Entity) => boolean): Entity | null {
    let best: Entity | null = null;
    let bd = tolPx;
    for (const it of this.items.values()) {
      if (!it.group.visible || (filter && !filter(it.e))) continue;
      for (const pl of it.polys) {
        let prev: Vec2 | null = null;
        for (const p of pl) {
          const s = this.vp.project(p);
          if (s && prev) {
            const d = segDist(screen, prev, s);
            if (d < bd) { bd = d; best = it.e; }
          }
          prev = s;
        }
      }
    }
    return best;
  }

  /** Nearest face of visible geometry under the pen. */
  pickFace(screen: Vec2): { face: Face; p: Vec3; t: number; normal: Vec3 } | null {
    const r = this.vp.ray(screen);
    let best: { face: Face; p: Vec3; t: number; normal: Vec3 } | null = this.solid?.pickFace(screen) ?? null;
    for (const it of this.items.values()) {
      if (!it.group.visible || !it.solidFaces.length) continue;
      const h = rayFaces(it.solidFaces, r.origin, r.dir);
      if (h && (!best || h.t < best.t - 1e-6)) best = h;
    }
    return best;
  }

  /** Faces of one entity (solid faces for an extrusion). */
  facesOf(id: string): Face[] {
    const it = this.items.get(id);
    if (it?.e.type === 'extrusion') return this.solid?.facesOf(id) ?? [];
    return it?.solidFaces ?? [];
  }

  /** Nearest straight edge within tolPx, with the point on it nearest the pen. */
  pickEdge(screen: Vec2, tolPx: number): { e: Entity; a: Vec3; b: Vec3; near: Vec3 } | null {
    let best: { e: Entity; a: Vec3; b: Vec3; near: Vec3 } | null = null;
    let bd = tolPx;
    for (const it of this.items.values()) {
      if (!it.group.visible || isDimension(it.e)) continue;
      for (const [a, b] of it.segs) {
        const sa = this.vp.project(a), sb = this.vp.project(b);
        if (!sa || !sb) continue;
        const d = segDist(screen, sa, sb);
        if (d < bd) {
          bd = d;
          const dx = sb[0] - sa[0], dy = sb[1] - sa[1];
          const l2 = dx * dx + dy * dy;
          const t = l2 > 0 ? Math.max(0, Math.min(1, ((screen[0] - sa[0]) * dx + (screen[1] - sa[1]) * dy) / l2)) : 0;
          best = { e: it.e, a, b, near: add3(a, scale3(sub3(b, a), t)) };
        }
      }
    }
    return best;
  }

  /** Visible entities whose drawing lies entirely inside a screen polygon. */
  inside(poly: Vec2[]): Entity[] {
    const out: Entity[] = [];
    for (const it of this.items.values()) {
      if (!it.group.visible) continue;
      let all = true;
      for (const pl of it.polys) for (const p of pl) {
        const s = this.vp.project(p);
        if (!s || !pointInPoly(s, poly)) { all = false; break; }
      }
      if (all) out.push(it.e);
    }
    return out;
  }

  // ── Preview (shape being drawn, live ink) ──────────────────

  setPreview(items: { plane: Frame; shape: Shape; style: Style }[]) {
    this.clearPreview();
    for (const it of items) {
      const polys = strokes(it.shape).map((pl) => pl.map((p) => to3D(it.plane, p)));
      const l = makeSegments(polys, this.mats.get(it.style, { preview: true, dim: isDimension(it.shape) }));
      l.renderOrder = 10;
      this.previewGroup.add(l);
    }
  }

  /** Preview whole entities (e.g. moved or mirrored copies), extrusions included. */
  setPreviewEntities(list: Entity[]) {
    this.clearPreview();
    for (const e of list) {
      const l = makeSegments(entityPolylines(e), this.mats.get(e.style, { preview: true, highlight: '#2563eb' }));
      l.renderOrder = 10;
      this.previewGroup.add(l);
    }
  }

  clearPreview() {
    for (const c of [...this.previewGroup.children]) {
      this.previewGroup.remove(c);
      (c as LineSegments2).geometry.dispose();
    }
  }
}

function straightEdges(e: Entity): [Vec3, Vec3][] {
  if (isDimension(e)) return [];
  const out: [Vec3, Vec3][] = [];
  for (const part of expand(e)) {
    if (part.type === 'line') out.push([to3D(part.plane, part.a), to3D(part.plane, part.b)]);
    else if (part.type === 'polyline') {
      const n = part.pts.length;
      for (let i = 0; i < (part.closed ? n : n - 1); i++) out.push([to3D(part.plane, part.pts[i]), to3D(part.plane, part.pts[(i + 1) % n])]);
    }
  }
  return out;
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export function pointInPoly(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
