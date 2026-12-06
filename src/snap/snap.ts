// Snap engine: given a pen position, find the best point to use.
// Tolerances are in screen pixels; geometry is resolved on the active plane.

import { Vec2, Vec3, sub2, add2, scale2, dot2, dist2, norm2, fromAngle, len2, angle2, perp2 } from '../geom/vec';
import { Frame, to2D, to3D, coplanar, planeDistance, projectToPlane } from '../geom/frame';
import { keyPoints, nearestOnShape, intersectShapes, shapePrims, lineCircle, lineLine, KeyKind } from '../geom/curves';
import type { Entity, Shape } from '../model/types';

export type SnapKind =
  | 'free' | 'endpoint' | 'midpoint' | 'center' | 'quadrant' | 'intersection'
  | 'origin' | 'projection' | 'on' | 'angle' | 'align' | 'grid' | 'parallel' | 'perpendicular';

export interface Guide { a: Vec3; b: Vec3 }

export interface SnapResult {
  /** Snapped point in active-plane coordinates. */
  p: Vec2;
  kind: SnapKind;
  /** Entity the snap came from, if any. */
  entityId?: string;
  guides: Guide[];
}

export interface SnapQuery {
  screen: Vec2;
  plane: Frame;
  /** Raw pen hit on the plane. */
  raw: Vec2;
  unitsPerPx: number;
  /** Previous point of the shape being drawn (enables angle/parallel snaps). */
  from?: Vec2;
  exclude?: Set<string>;
  /** Restrict to point snaps (e.g. picking a plane origin). */
  pointsOnly?: boolean;
}

export interface SnapSettings {
  enabled: boolean;
  grid: boolean;
  gridStep: number;
  angleStep: number;
  tolPx: number;
}

export type Projector = (p: Vec3) => Vec2 | null;

const POINT_BONUS: Record<KeyKind | 'intersection' | 'origin' | 'projection', number> = {
  endpoint: 5, center: 4, intersection: 4, midpoint: 3, quadrant: 2, origin: 2, projection: 0,
};

interface ConstraintLine { p: Vec2; d: Vec2; kind: SnapKind; guideFrom: Vec2 }

export class SnapEngine {
  /** Recently snapped-to points (active plane 3D) used for alignment inference. */
  private recentPoints: Vec3[] = [];
  /** Recently touched line directions (3D) for parallel/perpendicular inference. */
  private recentDirs: { d: Vec3; id: string }[] = [];

  constructor(
    private getEntities: () => Entity[],
    private project: Projector,
    public settings: SnapSettings,
  ) {}

  clearInference(): void {
    this.recentPoints = [];
    this.recentDirs = [];
  }

  snap(q: SnapQuery, suspended = false): SnapResult {
    const free: SnapResult = { p: q.raw, kind: 'free', guides: [] };
    if (!this.settings.enabled || suspended) return free;

    const tol = this.settings.tolPx;
    const u = q.unitsPerPx;
    const entities = this.getEntities().filter((e) => !q.exclude?.has(e.id));

    // Bring coplanar entities into active-plane coordinates once.
    const local: { e: Entity; s: Shape }[] = [];
    const offPlane: Entity[] = [];
    for (const e of entities) {
      if (coplanar(e.plane, q.plane)) local.push({ e, s: toPlane(e, q.plane) });
      else offPlane.push(e);
    }

    // ── 1. Point snaps ────────────────────────────────────────
    let best: { p: Vec2; kind: SnapKind; score: number; id?: string; guides: Guide[] } | null = null;
    const consider = (p2: Vec2, kind: SnapKind, bonus: number, id?: string, guides: Guide[] = [], tolMul = 1) => {
      const s = this.project(to3D(q.plane, p2));
      if (!s) return;
      const d = dist2(s, q.screen);
      if (d > tol * tolMul) return;
      const score = d - bonus;
      if (!best || score < best.score) best = { p: p2, kind, score, id, guides };
    };

    for (const { e, s } of local) {
      for (const k of keyPoints(s)) consider(k.p, k.kind, POINT_BONUS[k.kind], e.id);
    }
    for (const e of offPlane) {
      for (const k of keyPoints(e)) {
        const p3 = to3D(e.plane, k.p);
        if (Math.abs(planeDistance(q.plane, p3)) < 1e-3) {
          consider(to2D(q.plane, p3), k.kind, POINT_BONUS[k.kind], e.id);
        } else if (k.kind !== 'midpoint') {
          // Foot of the point on the active plane: lets you line up with geometry elsewhere.
          const foot = projectToPlane(q.plane, p3);
          consider(to2D(q.plane, foot), 'projection', POINT_BONUS.projection, e.id, [{ a: p3, b: foot }], 0.75);
        }
      }
    }
    consider([0, 0], 'origin', POINT_BONUS.origin);

    // Intersections among coplanar entities close to the pen.
    const near = local.filter(({ s }) => nearestOnShape(q.raw, s).d < tol * u * 2);
    for (let i = 0; i < near.length; i++) {
      for (let j = i; j < near.length; j++) {
        const pts = i === j
          ? (near[i].s.type === 'polyline' || near[i].s.type === 'spline' ? intersectShapes(near[i].s, near[i].s, true) : [])
          : intersectShapes(near[i].s, near[j].s);
        for (const p of pts) consider(p, 'intersection', POINT_BONUS.intersection);
      }
    }

    if (best) {
      const b = best as { p: Vec2; kind: SnapKind; id?: string; guides: Guide[] };
      this.rememberPoint(to3D(q.plane, b.p));
      return { p: b.p, kind: b.kind, entityId: b.id, guides: b.guides };
    }
    if (q.pointsOnly) return free;

    // ── 2. Constraint lines (angle, alignment, parallel/perpendicular) ──
    const lines: { line: ConstraintLine; d: number }[] = [];
    const addLine = (line: ConstraintLine) => {
      const d = Math.abs(dot2(sub2(q.raw, line.p), perp2(line.d)));
      if (d < tol * u) lines.push({ line, d });
    };
    if (q.from) {
      const step = (this.settings.angleStep * Math.PI) / 180;
      const v = sub2(q.raw, q.from);
      if (len2(v) > tol * u) {
        const a = Math.round(angle2(v) / step) * step;
        addLine({ p: q.from, d: fromAngle(a), kind: 'angle', guideFrom: q.from });
        for (const rd of this.recentDirs) {
          const d2 = norm2(to2Ddir(q.plane, rd.d));
          if (len2(d2) < 0.5) continue;
          addLine({ p: q.from, d: d2, kind: 'parallel', guideFrom: q.from });
          addLine({ p: q.from, d: perp2(d2), kind: 'perpendicular', guideFrom: q.from });
        }
      }
    }
    for (const rp of this.recentPoints) {
      if (Math.abs(planeDistance(q.plane, rp)) > 1e-3) continue;
      const p2 = to2D(q.plane, rp);
      if (q.from && dist2(p2, q.from) < 1e-6) continue;
      addLine({ p: p2, d: [1, 0], kind: 'align', guideFrom: p2 });
      addLine({ p: p2, d: [0, 1], kind: 'align', guideFrom: p2 });
    }
    lines.sort((a, b) => a.d - b.d);

    // On-entity snap.
    let on: { p: Vec2; id: string; s: Shape } | null = null;
    let onD = tol * u;
    for (const { e, s } of local) {
      const r = nearestOnShape(q.raw, s);
      if (r.d < onD) { onD = r.d; on = { p: r.p, id: e.id, s }; }
    }

    const guide = (l: ConstraintLine, p: Vec2): Guide => ({ a: to3D(q.plane, l.guideFrom), b: to3D(q.plane, p) });

    if (lines.length && on) {
      // Constraint line ∩ entity.
      const l = lines[0].line;
      const hit = lineShapeHit(l, on.s, q.raw, tol * u * 1.5);
      if (hit) return { p: hit, kind: 'intersection', entityId: on.id, guides: [guide(l, hit)] };
    }
    if (lines.length >= 2) {
      for (let k = 1; k < lines.length; k++) {
        const a = lines[0].line, b = lines[k].line;
        const x = lineLine(a.p, a.d, b.p, b.d);
        if (x && dist2(x.p, q.raw) < tol * u * 1.2) {
          return { p: x.p, kind: a.kind, guides: [guide(a, x.p), guide(b, x.p)] };
        }
      }
    }
    if (on) {
      return { p: on.p, kind: 'on', entityId: on.id, guides: [] };
    }
    // An exact grid point that is closer than any constraint line wins.
    let gridP: Vec2 | null = null;
    if (this.settings.grid) {
      const g = this.settings.gridStep;
      const p: Vec2 = [Math.round(q.raw[0] / g) * g, Math.round(q.raw[1] / g) * g];
      if (dist2(p, q.raw) < tol * u * 0.7) gridP = p;
    }
    if (gridP && (!lines.length || dist2(gridP, q.raw) <= lines[0].d)) {
      return { p: gridP, kind: 'grid', guides: [] };
    }
    if (lines.length) {
      const l = lines[0].line;
      let t = dot2(sub2(q.raw, l.p), l.d);
      // Length snapping along angle rays: round to the grid step when close.
      if (l.kind !== 'align' && this.settings.grid) {
        const g = this.settings.gridStep;
        const tg = Math.round(t / g) * g;
        if (Math.abs(tg - t) < tol * u * 0.6) t = tg;
      }
      const p = add2(l.p, scale2(l.d, t));
      return { p, kind: l.kind, guides: [guide(l, p)] };
    }

    return free;
  }

  /** Nearest 3D key point of any entity, by screen distance. */
  pick3D(screen: Vec2, tolPx: number): { p: Vec3; kind: SnapKind; id: string } | null {
    let best: { p: Vec3; kind: SnapKind; id: string } | null = null;
    let bs = Infinity;
    for (const e of this.getEntities()) {
      for (const k of keyPoints(e)) {
        const p3 = to3D(e.plane, k.p);
        const s = this.project(p3);
        if (!s) continue;
        const d = dist2(s, screen);
        if (d > tolPx) continue;
        const score = d - POINT_BONUS[k.kind];
        if (score < bs) { bs = score; best = { p: p3, kind: k.kind, id: e.id }; }
      }
    }
    return best;
  }

  /** Remember a point the user used, for alignment inference. */
  rememberPoint(p: Vec3): void {
    const exists = this.recentPoints.findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 1e-6);
    if (exists >= 0) this.recentPoints.splice(exists, 1);
    this.recentPoints.push(p);
    if (this.recentPoints.length > 6) this.recentPoints.shift();
  }

  /** Remember a line entity the pen touched, for parallel/perpendicular inference. */
  rememberDirection(e: Entity): void {
    if (e.type !== 'line') return;
    const a = to3D(e.plane, e.a), b = to3D(e.plane, e.b);
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as Vec3;
    this.recentDirs = this.recentDirs.filter((r) => r.id !== e.id);
    this.recentDirs.push({ d, id: e.id });
    if (this.recentDirs.length > 2) this.recentDirs.shift();
  }
}

function to2Ddir(f: Frame, d: Vec3): Vec2 {
  return [d[0] * f.x[0] + d[1] * f.x[1] + d[2] * f.x[2], d[0] * f.y[0] + d[1] * f.y[1] + d[2] * f.y[2]];
}

/** Express a coplanar entity in another frame's 2D coordinates. */
export function toPlane(e: Entity, f: Frame): Shape {
  const m = (p: Vec2) => to2D(f, to3D(e.plane, p));
  // Orientation flip if the frames' normals point opposite ways.
  const ex = to2Ddir(f, e.plane.x);
  const ey = to2Ddir(f, e.plane.y);
  const flipped = ex[0] * ey[1] - ex[1] * ey[0] < 0;
  const rot = Math.atan2(ex[1], ex[0]);
  switch (e.type) {
    case 'line': return { type: 'line', a: m(e.a), b: m(e.b) };
    case 'circle': return { type: 'circle', c: m(e.c), r: e.r };
    case 'arc': {
      if (!flipped) return { type: 'arc', c: m(e.c), r: e.r, start: e.start + rot, end: e.end + rot };
      // Mirrored: angles negate and direction reverses.
      return { type: 'arc', c: m(e.c), r: e.r, start: rot - e.end, end: rot - e.start };
    }
    case 'polyline': return { type: 'polyline', pts: e.pts.map(m), closed: e.closed };
    case 'spline': return { type: 'spline', pts: e.pts.map(m), closed: e.closed };
    case 'freehand': return { type: 'freehand', pts: e.pts.map(m) };
    case 'dimLinear': return { type: 'dimLinear', a: m(e.a), b: m(e.b), off: flipped ? -e.off : e.off };
    case 'dimRadial': return { type: 'dimRadial', c: m(e.c), r: e.r, angle: flipped ? rot - e.angle : e.angle + rot, diameter: e.diameter };
    case 'extrusion': {
      // Mirrored frames reverse loop orientation; reverse back so outer loops stay counter-clockwise.
      const loops = e.loops.map((l) => {
        const pts = l.pts.map(m);
        return { pts: flipped ? pts.reverse() : pts, ...(l.circle ? { circle: { c: m(l.circle.c), r: l.circle.r } } : {}) };
      });
      const { id: _i, layerId: _l, plane: _p, style: _s, ...rest } = e;
      return { ...rest, loops, seed: m(e.seed) };
    }
  }
}

function lineShapeHit(l: ConstraintLine, s: Shape, near: Vec2, maxD: number): Vec2 | null {
  let best: Vec2 | null = null;
  let bd = maxD;
  for (const prim of shapePrims(s)) {
    let hits: Vec2[] = [];
    if (prim.kind === 'seg') {
      const r = lineLine(l.p, l.d, prim.a, sub2(prim.b, prim.a));
      if (r && r.s >= -1e-9 && r.s <= 1 + 1e-9) hits = [r.p];
    } else {
      hits = lineCircle(l.p, l.d, prim.c, prim.r).map((h) => h.p).filter((p) => {
        if (prim.full) return true;
        const t = Math.atan2(p[1] - prim.c[1], p[0] - prim.c[0]);
        const sweep = ((prim.end - prim.start) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
        const dd = ((t - prim.start) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        return dd <= sweep + 1e-9;
      });
    }
    for (const h of hits) {
      const d = dist2(h, near);
      if (d < bd) { bd = d; best = h; }
    }
  }
  return best;
}
