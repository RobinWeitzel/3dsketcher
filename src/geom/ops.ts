// 2D editing operations: trim and fillet. All shapes in one plane's coordinates.

import { Vec2, add2, sub2, scale2, dot2, dist2, norm2, len2, angle2, normAngle } from './vec';
import { intersectShapes, lineLine, arcSweep, arcFrom3Points } from './curves';
import type { Shape } from '../model/types';

type LineS = Extract<Shape, { type: 'line' }>;
type ArcS = Extract<Shape, { type: 'arc' }>;

/**
 * Trim: remove the piece of `s` under `tap`, bounded by its intersections
 * with `cutters`. Returns the remaining pieces ([] = delete), or null if the
 * shape type can't be trimmed.
 */
export function trim(s: Shape, cutters: Shape[], tap: Vec2): Shape[] | null {
  const hits: Vec2[] = [];
  for (const c of cutters) hits.push(...intersectShapes(s, c));

  if (s.type === 'line') {
    const d = sub2(s.b, s.a);
    const L2 = dot2(d, d);
    if (L2 < 1e-12) return [];
    const ts = hits.map((p) => dot2(sub2(p, s.a), d) / L2).filter((t) => t > 1e-6 && t < 1 - 1e-6);
    const t0 = dot2(sub2(tap, s.a), d) / L2;
    const [lo, hi] = bracket(ts, t0, 0, 1);
    const out: Shape[] = [];
    if (lo > 1e-6) out.push({ type: 'line', a: s.a, b: add2(s.a, scale2(d, lo)) });
    if (hi < 1 - 1e-6) out.push({ type: 'line', a: add2(s.a, scale2(d, hi)), b: s.b });
    return out;
  }

  if (s.type === 'arc') {
    const sweep = arcSweep(s.start, s.end);
    const toT = (p: Vec2) => normAngle(angle2(sub2(p, s.c)) - s.start);
    const ts = hits.map(toT).filter((t) => t > 1e-6 && t < sweep - 1e-6);
    let t0 = toT(tap);
    if (t0 > sweep) t0 = t0 - sweep > Math.PI * 2 - t0 ? 0 : sweep;
    const [lo, hi] = bracket(ts, t0, 0, sweep);
    const out: Shape[] = [];
    if (lo > 1e-6) out.push({ ...s, end: normAngle(s.start + lo) });
    if (hi < sweep - 1e-6) out.push({ ...s, start: normAngle(s.start + hi) });
    return out;
  }

  if (s.type === 'circle') {
    const angs = dedupe(hits.map((p) => normAngle(angle2(sub2(p, s.c)))).sort((a, b) => a - b));
    if (angs.length < 2) return [];
    const t0 = normAngle(angle2(sub2(tap, s.c)));
    // Find the cyclic interval [lo, hi] containing t0, keep the rest: hi → lo.
    let lo = angs[angs.length - 1], hi = angs[0];
    for (let i = 0; i < angs.length - 1; i++) {
      if (t0 >= angs[i] && t0 <= angs[i + 1]) { lo = angs[i]; hi = angs[i + 1]; }
    }
    return [{ type: 'arc', c: s.c, r: s.r, start: hi, end: lo }];
  }
  return null;
}

function dedupe(a: number[]): number[] {
  return a.filter((v, i) => i === 0 || Math.abs(v - a[i - 1]) > 1e-7);
}

function bracket(ts: number[], t0: number, min: number, max: number): [number, number] {
  let lo = min, hi = max;
  for (const t of ts) {
    if (t <= t0 && t > lo) lo = t;
    if (t >= t0 && t < hi) hi = t;
  }
  return [lo, hi];
}

export interface FilletResult { l1: LineS; l2: LineS; arc: ArcS }

/**
 * Round the corner between two lines with radius r. `tap` picks which
 * quadrant to keep when the lines cross. Null if parallel or r too large.
 */
export function fillet(l1: LineS, l2: LineS, r: number, tap: Vec2): FilletResult | null {
  const x = lineLine(l1.a, sub2(l1.b, l1.a), l2.a, sub2(l2.b, l2.a));
  if (!x) return null;
  const P = x.p;
  const far = (l: LineS): Vec2 => {
    const score = (e: Vec2) => (dist2(e, P) < 1e-9 ? -Infinity : dot2(norm2(sub2(e, P)), sub2(tap, P)));
    return score(l.a) >= score(l.b) ? l.a : l.b;
  };
  const f1 = far(l1), f2 = far(l2);
  const d1 = norm2(sub2(f1, P)), d2 = norm2(sub2(f2, P));
  const cos = Math.max(-1, Math.min(1, dot2(d1, d2)));
  const theta = Math.acos(cos);
  if (theta < 1e-3 || theta > Math.PI - 1e-3) return null;
  const t = r / Math.tan(theta / 2);
  if (t > dist2(f1, P) + 1e-9 || t > dist2(f2, P) + 1e-9) return null;
  const T1 = add2(P, scale2(d1, t));
  const T2 = add2(P, scale2(d2, t));
  const bis = norm2(add2(d1, d2));
  const C = add2(P, scale2(bis, r / Math.sin(theta / 2)));
  const M = add2(C, scale2(norm2(sub2(P, C)), r));
  const arc = arcFrom3Points(T1, M, T2);
  if (!arc || len2(sub2(T1, T2)) < 1e-9) return null;
  return {
    l1: { type: 'line', a: f1, b: T1 },
    l2: { type: 'line', a: f2, b: T2 },
    arc: { type: 'arc', ...arc },
  };
}


