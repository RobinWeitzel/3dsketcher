import {
  Vec2, add2, sub2, scale2, dot2, cross2, dist2, len2, fromAngle, normAngle, mid2, EPS,
} from './vec';
import type { Shape } from '../model/types';

// ── Primitives: every shape decomposes into segments and arcs ──────────

export interface SegPrim { kind: 'seg'; a: Vec2; b: Vec2 }
/** CCW arc from start to end. A full circle has full=true. */
export interface ArcPrim { kind: 'arc'; c: Vec2; r: number; start: number; end: number; full: boolean }
export type Prim = SegPrim | ArcPrim;

/** CCW sweep of an arc from start to end, in (0, 2π]. */
export function arcSweep(start: number, end: number): number {
  const s = normAngle(end - start);
  return s < 1e-9 ? Math.PI * 2 : s;
}

/** Is angle t within the CCW arc start→end? */
export function angleOnArc(t: number, start: number, end: number, tol = 1e-9): boolean {
  const sweep = arcSweep(start, end);
  const d = normAngle(t - start);
  return d <= sweep + tol || d >= Math.PI * 2 - tol;
}

// ── Centripetal Catmull–Rom sampling ───────────────────────────────

export function catmullRom(pts: Vec2[], closed: boolean, samplesPerSeg = 12): Vec2[] {
  const n = pts.length;
  if (n < 3) return pts.map((p) => [...p] as Vec2);
  const out: Vec2[] = [];
  const get = (i: number): Vec2 => {
    if (closed) return pts[((i % n) + n) % n];
    if (i < 0) return sub2(scale2(pts[0], 2), pts[1]);
    if (i >= n) return sub2(scale2(pts[n - 1], 2), pts[n - 2]);
    return pts[i];
  };
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
    const alpha = 0.5;
    const tj = (ti: number, a: Vec2, b: Vec2) => ti + Math.pow(Math.max(dist2(a, b), EPS), alpha);
    const t0 = 0, t1 = tj(t0, p0, p1), t2 = tj(t1, p1, p2), t3 = tj(t2, p2, p3);
    for (let k = 0; k < samplesPerSeg; k++) {
      const t = t1 + ((t2 - t1) * k) / samplesPerSeg;
      const A1 = add2(scale2(p0, (t1 - t) / (t1 - t0)), scale2(p1, (t - t0) / (t1 - t0)));
      const A2 = add2(scale2(p1, (t2 - t) / (t2 - t1)), scale2(p2, (t - t1) / (t2 - t1)));
      const A3 = add2(scale2(p2, (t3 - t) / (t3 - t2)), scale2(p3, (t - t2) / (t3 - t2)));
      const B1 = add2(scale2(A1, (t2 - t) / (t2 - t0)), scale2(A2, (t - t0) / (t2 - t0)));
      const B2 = add2(scale2(A2, (t3 - t) / (t3 - t1)), scale2(A3, (t - t1) / (t3 - t1)));
      out.push(add2(scale2(B1, (t2 - t) / (t2 - t1)), scale2(B2, (t - t1) / (t2 - t1))));
    }
  }
  out.push([...(closed ? pts[0] : pts[n - 1])] as Vec2);
  return out;
}

function sampleArc(c: Vec2, r: number, start: number, sweep: number): Vec2[] {
  const n = Math.max(8, Math.ceil((sweep / (Math.PI * 2)) * 96));
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) out.push(add2(c, fromAngle(start + (sweep * i) / n, r)));
  return out;
}

/** Dense polyline approximation used for rendering and export. */
export function sampleShape(s: Shape): Vec2[] {
  switch (s.type) {
    case 'line': return [s.a, s.b];
    case 'polyline': return s.closed ? [...s.pts, s.pts[0]] : s.pts;
    case 'circle': return sampleArc(s.c, s.r, 0, Math.PI * 2);
    case 'arc': return sampleArc(s.c, s.r, s.start, arcSweep(s.start, s.end));
    case 'spline': return catmullRom(s.pts, s.closed);
    case 'freehand': return s.pts;
  }
}

/** Exact primitive decomposition (splines/freehand approximated by segments). */
export function shapePrims(s: Shape): Prim[] {
  switch (s.type) {
    case 'line': return [{ kind: 'seg', a: s.a, b: s.b }];
    case 'circle': return [{ kind: 'arc', c: s.c, r: s.r, start: 0, end: 0, full: true }];
    case 'arc': return [{ kind: 'arc', c: s.c, r: s.r, start: s.start, end: s.end, full: false }];
    case 'polyline':
    case 'spline':
    case 'freehand': {
      const pts = s.type === 'polyline' ? sampleShape(s) : sampleShape(s);
      const out: Prim[] = [];
      for (let i = 1; i < pts.length; i++) out.push({ kind: 'seg', a: pts[i - 1], b: pts[i] });
      return out;
    }
  }
}

export type KeyKind = 'endpoint' | 'midpoint' | 'center' | 'quadrant';
export interface KeyPoint { p: Vec2; kind: KeyKind }

/** Characteristic snap points of a shape. */
export function keyPoints(s: Shape): KeyPoint[] {
  const out: KeyPoint[] = [];
  switch (s.type) {
    case 'line':
      out.push({ p: s.a, kind: 'endpoint' }, { p: s.b, kind: 'endpoint' }, { p: mid2(s.a, s.b), kind: 'midpoint' });
      break;
    case 'polyline': {
      const n = s.pts.length;
      for (const p of s.pts) out.push({ p, kind: 'endpoint' });
      const segs = s.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) out.push({ p: mid2(s.pts[i], s.pts[(i + 1) % n]), kind: 'midpoint' });
      if (s.closed && n === 4) {
        out.push({ p: mid2(s.pts[0], s.pts[2]), kind: 'center' });
      }
      break;
    }
    case 'circle':
      out.push({ p: s.c, kind: 'center' });
      for (let i = 0; i < 4; i++) out.push({ p: add2(s.c, fromAngle((i * Math.PI) / 2, s.r)), kind: 'quadrant' });
      break;
    case 'arc': {
      const sweep = arcSweep(s.start, s.end);
      out.push(
        { p: add2(s.c, fromAngle(s.start, s.r)), kind: 'endpoint' },
        { p: add2(s.c, fromAngle(s.end, s.r)), kind: 'endpoint' },
        { p: add2(s.c, fromAngle(s.start + sweep / 2, s.r)), kind: 'midpoint' },
        { p: s.c, kind: 'center' },
      );
      for (let i = 0; i < 4; i++) {
        const t = (i * Math.PI) / 2;
        if (angleOnArc(t, s.start, s.end, -1e-6)) out.push({ p: add2(s.c, fromAngle(t, s.r)), kind: 'quadrant' });
      }
      break;
    }
    case 'spline':
      if (s.closed) break;
      out.push({ p: s.pts[0], kind: 'endpoint' }, { p: s.pts[s.pts.length - 1], kind: 'endpoint' });
      break;
    case 'freehand':
      out.push({ p: s.pts[0], kind: 'endpoint' }, { p: s.pts[s.pts.length - 1], kind: 'endpoint' });
      break;
  }
  return out;
}

// ── Nearest point ───────────────────────────────────────────────────

export function nearestOnSeg(p: Vec2, a: Vec2, b: Vec2): { p: Vec2; t: number } {
  const ab = sub2(b, a);
  const l2 = dot2(ab, ab);
  if (l2 < EPS) return { p: [...a] as Vec2, t: 0 };
  const t = Math.max(0, Math.min(1, dot2(sub2(p, a), ab) / l2));
  return { p: add2(a, scale2(ab, t)), t };
}

export function nearestOnPrim(p: Vec2, prim: Prim): Vec2 {
  if (prim.kind === 'seg') return nearestOnSeg(p, prim.a, prim.b).p;
  const d = sub2(p, prim.c);
  let t = Math.atan2(d[1], d[0]);
  if (!prim.full && !angleOnArc(t, prim.start, prim.end)) {
    const a = add2(prim.c, fromAngle(prim.start, prim.r));
    const b = add2(prim.c, fromAngle(prim.end, prim.r));
    return dist2(p, a) < dist2(p, b) ? a : b;
  }
  if (len2(d) < EPS) t = prim.full ? 0 : prim.start;
  return add2(prim.c, fromAngle(t, prim.r));
}

export function nearestOnShape(p: Vec2, s: Shape): { p: Vec2; d: number } {
  let best: Vec2 = [0, 0];
  let bd = Infinity;
  for (const prim of shapePrims(s)) {
    const q = nearestOnPrim(p, prim);
    const d = dist2(p, q);
    if (d < bd) { bd = d; best = q; }
  }
  return { p: best, d: bd };
}

// ── Intersections ───────────────────────────────────────────────────

/** Infinite-line intersection of p1+t*d1 and p2+s*d2. */
export function lineLine(p1: Vec2, d1: Vec2, p2: Vec2, d2: Vec2): { p: Vec2; t: number; s: number } | null {
  const den = cross2(d1, d2);
  if (Math.abs(den) < EPS) return null;
  const w = sub2(p2, p1);
  const t = cross2(w, d2) / den;
  const s = cross2(w, d1) / den;
  return { p: add2(p1, scale2(d1, t)), t, s };
}

function segSeg(a: SegPrim, b: SegPrim): Vec2[] {
  const r = lineLine(a.a, sub2(a.b, a.a), b.a, sub2(b.b, b.a));
  if (!r) return [];
  const e = 1e-9;
  return r.t >= -e && r.t <= 1 + e && r.s >= -e && r.s <= 1 + e ? [r.p] : [];
}

/** Infinite line vs circle. */
export function lineCircle(p: Vec2, d: Vec2, c: Vec2, r: number): { p: Vec2; t: number }[] {
  const f = sub2(p, c);
  const A = dot2(d, d);
  const B = 2 * dot2(f, d);
  const C = dot2(f, f) - r * r;
  const disc = B * B - 4 * A * C;
  if (A < EPS || disc < 0) return [];
  const sq = Math.sqrt(disc);
  const ts = disc < 1e-12 ? [-B / (2 * A)] : [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
  return ts.map((t) => ({ p: add2(p, scale2(d, t)), t }));
}

export function circleCircle(c1: Vec2, r1: number, c2: Vec2, r2: number): Vec2[] {
  const d = dist2(c1, c2);
  if (d < EPS || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h2 = r1 * r1 - a * a;
  const h = h2 > 0 ? Math.sqrt(h2) : 0;
  const u = scale2(sub2(c2, c1), 1 / d);
  const m = add2(c1, scale2(u, a));
  if (h < 1e-9) return [m];
  return [add2(m, [-u[1] * h, u[0] * h]), add2(m, [u[1] * h, -u[0] * h])];
}

function onArcPrim(q: Vec2, a: ArcPrim): boolean {
  if (a.full) return true;
  const t = Math.atan2(q[1] - a.c[1], q[0] - a.c[0]);
  return angleOnArc(t, a.start, a.end, 1e-7);
}

export function intersectPrims(a: Prim, b: Prim): Vec2[] {
  if (a.kind === 'seg' && b.kind === 'seg') return segSeg(a, b);
  if (a.kind === 'arc' && b.kind === 'arc') {
    return circleCircle(a.c, a.r, b.c, b.r).filter((q) => onArcPrim(q, a) && onArcPrim(q, b));
  }
  const s = (a.kind === 'seg' ? a : b) as SegPrim;
  const c = (a.kind === 'arc' ? a : b) as ArcPrim;
  return lineCircle(s.a, sub2(s.b, s.a), c.c, c.r)
    .filter((h) => h.t >= -1e-9 && h.t <= 1 + 1e-9 && onArcPrim(h.p, c))
    .map((h) => h.p);
}

export function intersectShapes(a: Shape, b: Shape, sameShape = false): Vec2[] {
  const pa = shapePrims(a);
  const pb = sameShape ? pa : shapePrims(b);
  const out: Vec2[] = [];
  for (let i = 0; i < pa.length; i++) {
    for (let j = sameShape ? i + 2 : 0; j < pb.length; j++) {
      for (const q of intersectPrims(pa[i], pb[j])) out.push(q);
    }
  }
  return out;
}

// ── Transform helpers used by recognisers and editing ─────────────

export function shapeLength(s: Shape): number {
  if (s.type === 'line') return dist2(s.a, s.b);
  if (s.type === 'circle') return Math.PI * 2 * s.r;
  if (s.type === 'arc') return arcSweep(s.start, s.end) * s.r;
  const pts = sampleShape(s);
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += dist2(pts[i - 1], pts[i]);
  return l;
}

/** Map all 2D coordinates of a shape through f (must be a similarity). */
export function mapShape<T extends Shape>(s: T, f: (p: Vec2) => Vec2, rot = 0, scale = 1): T {
  switch (s.type) {
    case 'line': return { ...s, a: f(s.a), b: f(s.b) };
    case 'circle': return { ...s, c: f(s.c), r: s.r * scale };
    case 'arc': return { ...s, c: f(s.c), r: s.r * scale, start: s.start + rot, end: s.end + rot };
    case 'polyline':
    case 'spline':
    case 'freehand':
      return { ...s, pts: s.pts.map(f) } as T;
  }
  return s;
}

/**
 * Arc from a through m to b. Returns null when the points are collinear.
 * The result is stored CCW, so it may run b→a.
 */
export function arcFrom3Points(a: Vec2, m: Vec2, b: Vec2): { c: Vec2; r: number; start: number; end: number } | null {
  const ax = a[0], ay = a[1], bx = m[0], by = m[1], cx = b[0], cy = b[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return null;
  const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
  const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
  const c: Vec2 = [ux, uy];
  const r = dist2(c, a);
  const ta = Math.atan2(a[1] - uy, a[0] - ux);
  const tb = Math.atan2(b[1] - uy, b[0] - ux);
  const tm = Math.atan2(m[1] - uy, m[0] - ux);
  // CCW from a to b passes through m?
  if (angleOnArc(tm, ta, tb)) return { c, r, start: normAngle(ta), end: normAngle(tb) };
  return { c, r, start: normAngle(tb), end: normAngle(ta) };
}
