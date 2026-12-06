// Turns a raw pen stroke (2D, on the work plane) into a clean shape.
// All tolerances are expressed in screen pixels and converted with
// `unitsPerPx`, so recognition feels the same at any zoom level.

import {
  Vec2, sub2, add2, scale2, dist2, dot2, angle2, rotate2, pathLength, bbox2, normAngle, angleDiff,
} from '../geom/vec';
import { resample, smooth, rdp, fitLine, fitCircle, findCorners, windingCoverage } from '../geom/fit';
import { lineLine } from '../geom/curves';
import type { Shape } from '../model/types';

export type RecognizedKind = 'line' | 'polyline' | 'rectangle' | 'circle' | 'arc' | 'curve';

export interface RecognizeOptions {
  /** Plane units (mm) per screen pixel at the stroke. */
  unitsPerPx: number;
  /** Relaxed thresholds: user explicitly asked for a shape (press-and-hold). */
  force?: boolean;
  /** Angle increment (deg) that rectangle orientation snaps to. 0 = off. */
  angleStep?: number;
}

export interface Recognized {
  kind: RecognizedKind;
  shape: Shape;
}

const DEG = Math.PI / 180;

export function freehandShape(raw: Vec2[], unitsPerPx: number): Shape {
  const pts = smooth(resample(raw, Math.max(unitsPerPx * 1.5, 1e-6)), 1);
  return { type: 'freehand', pts };
}

export function recognize(raw: Vec2[], opts: RecognizeOptions): Recognized | null {
  const u = opts.unitsPerPx;
  const relax = opts.force ? 2.2 : 1;
  const len = pathLength(raw);
  if (raw.length < 2 || len < 6 * u) return null;

  const spacing = Math.max(len / 128, u * 1.5);
  const pts = smooth(resample(raw, spacing), 2);
  const n = pts.length;
  if (n < 3) {
    return { kind: 'line', shape: { type: 'line', a: [...raw[0]] as Vec2, b: [...raw[raw.length - 1]] as Vec2 } };
  }

  const gap = dist2(pts[0], pts[n - 1]);
  const closed = len > 40 * u && gap < Math.max(0.14 * len, 22 * u) * (opts.force ? 1.4 : 1);

  // 1. Straight line.
  if (!closed) {
    const f = fitLine(pts);
    const chord = dist2(pts[0], pts[n - 1]);
    if (f.maxErr < Math.max(0.035 * chord, 4 * u) * relax && chord > 0.8 * len) {
      return { kind: 'line', shape: { type: 'line', a: f.a, b: f.b } };
    }
  }

  // 2. Polygon (corners joined by straight runs).
  const poly = detectPolygon(raw, len, closed, u, relax, opts);
  if (poly) return poly;

  // 3. Circle / arc.
  const cf = fitCircle(pts);
  if (cf && cf.r > 3 * u) {
    const relErr = cf.rmsErr / cf.r;
    const coverage = windingCoverage(pts, cf.c);
    if (closed || coverage > 0.92) {
      if (relErr < 0.07 * relax && cf.maxErr / cf.r < 0.22 * relax) {
        return { kind: 'circle', shape: { type: 'circle', c: cf.c, r: cf.r } };
      }
    } else if (coverage > 0.08 && relErr < 0.05 * relax && cf.maxErr < Math.max(0.15 * cf.r, 6 * u) * relax) {
      {
        const a0 = angle2(sub2(pts[0], cf.c));
        const a1 = angle2(sub2(pts[n - 1], cf.c));
        // Direction from the signed sweep of the stroke.
        let sweep = 0;
        for (let i = 1; i < n; i++) sweep += angleDiff(angle2(sub2(pts[i - 1], cf.c)), angle2(sub2(pts[i], cf.c)));
        const [start, end] = sweep >= 0 ? [a0, a1] : [a1, a0];
        return { kind: 'arc', shape: { type: 'arc', c: cf.c, r: cf.r, start: normAngle(start), end: normAngle(end) } };
      }
    }
  }

  // 4. Smooth curve.
  const simp = rdp(pts, Math.max(1.5 * u, 0.008 * len));
  let curvePts = simp;
  if (closed && curvePts.length > 3) curvePts = curvePts.slice(0, -1);
  if (curvePts.length < 2) curvePts = [pts[0], pts[n - 1]];
  if (curvePts.length === 2) return { kind: 'line', shape: { type: 'line', a: curvePts[0], b: curvePts[1] } };
  return { kind: 'curve', shape: { type: 'spline', pts: curvePts, closed: closed && curvePts.length > 2 } };
}

function diag(pts: Vec2[]): number {
  const b = bbox2(pts);
  return Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1]);
}

interface Run { a: Vec2; d: Vec2; i0: number; i1: number; len: number }

function detectPolygon(
  raw: Vec2[], len: number, closed: boolean, u: number, relax: number, opts: RecognizeOptions,
): Recognized | null {
  const sp = resample(raw, Math.max(diag(raw) / 40, u));
  const corners = findCorners(sp, 3, 0.95);
  if (corners.length < 3) return null;

  // Fit a line to every run between corners; every run must be straight.
  let runs: Run[] = [];
  for (let k = 1; k < corners.length; k++) {
    const i0 = corners[k - 1], i1 = corners[k];
    const seg = sp.slice(i0, i1 + 1);
    const segLen = pathLength(seg);
    if (seg.length < 2) continue;
    // Trim the noisy samples right next to the corners before fitting.
    const trim = seg.length > 6 ? 1 : 0;
    const core = seg.slice(trim, seg.length - trim);
    const f = fitLine(core.length >= 2 ? core : seg);
    if (f.maxErr > Math.max(0.07 * segLen, 4 * u) * relax) return null;
    runs.push({ a: f.p, d: f.d, i0, i1, len: segLen });
  }
  if (runs.length < 2) return null;

  // Merge consecutive runs that are almost parallel (spurious corners).
  const parallel = (r: Run, s: Run) => Math.abs(dot2(r.d, s.d)) > Math.cos(12 * DEG);
  const merged: Run[] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && parallel(last, r)) {
      const seg = sp.slice(last.i0, r.i1 + 1);
      const f = fitLine(seg);
      merged[merged.length - 1] = { a: f.p, d: f.d, i0: last.i0, i1: r.i1, len: last.len + r.len };
    } else merged.push(r);
  }
  runs = merged;
  if (closed && runs.length > 3 && parallel(runs[0], runs[runs.length - 1])) {
    const first = runs[0], last = runs[runs.length - 1];
    const seg = sp.slice(last.i0).concat(sp.slice(0, first.i1 + 1));
    const f = fitLine(seg);
    runs = [{ a: f.p, d: f.d, i0: last.i0, i1: first.i1, len: first.len + last.len }, ...runs.slice(1, -1)];
  }
  // Tiny runs are usually hooks at the stroke ends.
  runs = runs.filter((r, i) => r.len > Math.max(0.04 * len, 8 * u) || (i !== 0 && i !== runs.length - 1));
  if (runs.length < 2) return null;
  if (closed && runs.length < 3) return null;

  // Vertices from intersections of adjacent fitted lines.
  const verts: Vec2[] = [];
  const meet = (r: Run, s: Run): Vec2 | null => lineLine(r.a, r.d, s.a, s.d)?.p ?? null;
  if (closed) {
    for (let k = 0; k < runs.length; k++) {
      const p = meet(runs[(k - 1 + runs.length) % runs.length], runs[k]);
      if (!p) return null;
      verts.push(p);
    }
  } else {
    const first = runs[0];
    const start = sp[first.i0];
    verts.push(add2(first.a, scale2(first.d, dot2(sub2(start, first.a), first.d))));
    for (let k = 1; k < runs.length; k++) {
      const p = meet(runs[k - 1], runs[k]);
      if (!p) return null;
      verts.push(p);
    }
    const last = runs[runs.length - 1];
    const end = sp[last.i1];
    verts.push(add2(last.a, scale2(last.d, dot2(sub2(end, last.a), last.d))));
  }
  // Corners must be sharp: each vertex lies close to the ink and the
  // direction really turns there. Smooth curves fail this, because the
  // intersection of their tangent lines lies away from the stroke.
  const inner = closed ? verts : verts.slice(1, -1);
  const innerRuns = closed ? runs.map((_, k) => [runs[(k - 1 + runs.length) % runs.length], runs[k]]) : runs.slice(1).map((r, k) => [runs[k], r]);
  for (let k = 0; k < inner.length; k++) {
    const v = inner[k];
    const [r0, r1] = innerRuns[k];
    let nearest = Infinity;
    for (const p of sp) nearest = Math.min(nearest, dist2(p, v));
    const tol = Math.max(5 * u, 0.06 * Math.min(r0.len, r1.len)) * relax;
    if (nearest > tol) return null;
    if (Math.abs(dot2(r0.d, r1.d)) > Math.cos(20 * DEG)) return null;
  }

  if (closed && verts.length === 4) {
    const rect = squareUp(verts, opts.force ? 22 : 14, opts.angleStep ?? 0);
    if (rect) return { kind: 'rectangle', shape: { type: 'polyline', pts: rect, closed: true } };
  }
  return { kind: 'polyline', shape: { type: 'polyline', pts: verts, closed } };
}

/** If the quad is nearly a rectangle, return an exact rectangle. */
function squareUp(v: Vec2[], tolDeg: number, angleStep: number): Vec2[] | null {
  for (let i = 0; i < 4; i++) {
    const a = sub2(v[(i + 3) % 4], v[i]);
    const b = sub2(v[(i + 1) % 4], v[i]);
    const cos = Math.abs(dot2(a, b)) / (Math.hypot(...a) * Math.hypot(...b));
    if (cos > Math.sin(tolDeg * DEG)) return null;
  }
  // Orientation from the longest edge, folded into [0, 90°).
  let best = 0, bestLen = -1;
  for (let i = 0; i < 4; i++) {
    const l = dist2(v[i], v[(i + 1) % 4]);
    if (l > bestLen) { bestLen = l; best = i; }
  }
  let theta = angle2(sub2(v[(best + 1) % 4], v[best]));
  theta = ((theta % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
  if (angleStep > 0) {
    const step = angleStep * DEG;
    const snapped = Math.round(theta / step) * step;
    if (Math.abs(snapped - theta) < 6 * DEG) theta = snapped;
  }
  const c: Vec2 = scale2(v.reduce((s, p) => add2(s, p), [0, 0] as Vec2), 0.25);
  const local = v.map((p) => rotate2(sub2(p, c), -theta));
  // Average opposite extents for a balanced fit.
  const xs = local.map((p) => p[0]).sort((a, b) => a - b);
  const ys = local.map((p) => p[1]).sort((a, b) => a - b);
  const x0 = (xs[0] + xs[1]) / 2, x1 = (xs[2] + xs[3]) / 2;
  const y0 = (ys[0] + ys[1]) / 2, y1 = (ys[2] + ys[3]) / 2;
  const corners: Vec2[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return corners.map((p) => add2(rotate2(p, theta), c));
}


