import { Vec2, add2, sub2, scale2, dist2, dot2, cross2, len2, pathLength, EPS } from './vec';

/** Resample a path to evenly spaced points. */
export function resample(pts: Vec2[], spacing: number): Vec2[] {
  if (pts.length < 2 || spacing <= 0) return pts.map((p) => [...p] as Vec2);
  const out: Vec2[] = [[...pts[0]] as Vec2];
  let acc = 0;
  let prev = pts[0];
  for (let i = 1; i < pts.length; i++) {
    let cur = pts[i];
    let d = dist2(prev, cur);
    while (acc + d >= spacing) {
      const t = (spacing - acc) / d;
      const q: Vec2 = [prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t];
      out.push(q);
      prev = q;
      d = dist2(prev, cur);
      acc = 0;
    }
    acc += d;
    prev = cur;
  }
  const last = pts[pts.length - 1];
  if (dist2(out[out.length - 1], last) > spacing * 0.3) out.push([...last] as Vec2);
  else out[out.length - 1] = [...last] as Vec2;
  return out;
}

/** Moving-average smoothing that keeps the end points fixed. */
export function smooth(pts: Vec2[], radius = 2, closed = false): Vec2[] {
  const n = pts.length;
  if (n < 3 || radius < 1) return pts.map((p) => [...p] as Vec2);
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) { out.push([...pts[i]] as Vec2); continue; }
    let sx = 0, sy = 0, c = 0;
    for (let k = -radius; k <= radius; k++) {
      let j = i + k;
      if (closed) j = ((j % n) + n) % n;
      else if (j < 0 || j >= n) continue;
      const w = radius + 1 - Math.abs(k);
      sx += pts[j][0] * w; sy += pts[j][1] * w; c += w;
    }
    out.push([sx / c, sy / c]);
  }
  return out;
}

function perpDist(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub2(b, a);
  const l = len2(ab);
  if (l < EPS) return dist2(p, a);
  return Math.abs(cross2(ab, sub2(p, a))) / l;
}

/** Ramer–Douglas–Peucker simplification. */
export function rdp(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length < 3) return pts.map((p) => [...p] as Vec2);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop()!;
    let md = -1, mi = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const d = perpDist(pts[i], pts[i0], pts[i1]);
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol && mi > 0) {
      keep[mi] = 1;
      stack.push([i0, mi], [mi, i1]);
    }
  }
  return pts.filter((_, i) => keep[i]).map((p) => [...p] as Vec2);
}

export interface LineFit {
  /** Point on the line (centroid). */
  p: Vec2;
  /** Unit direction. */
  d: Vec2;
  /** Max perpendicular deviation. */
  maxErr: number;
  rmsErr: number;
  /** Projected extent along d: endpoints. */
  a: Vec2;
  b: Vec2;
}

/** Total-least-squares line fit (principal axis). */
export function fitLine(pts: Vec2[]): LineFit {
  const n = pts.length;
  let cx = 0, cy = 0;
  for (const p of pts) { cx += p[0]; cy += p[1]; }
  cx /= n; cy /= n;
  let sxx = 0, sxy = 0, syy = 0;
  for (const p of pts) {
    const dx = p[0] - cx, dy = p[1] - cy;
    sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
  }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let d: Vec2 = [Math.cos(theta), Math.sin(theta)];
  // Orient along the stroke direction.
  if (dot2(d, sub2(pts[n - 1], pts[0])) < 0) d = [-d[0], -d[1]];
  const c: Vec2 = [cx, cy];
  let maxErr = 0, sq = 0;
  for (const p of pts) {
    const e = Math.abs(cross2(d, sub2(p, c)));
    if (e > maxErr) maxErr = e;
    sq += e * e;
  }
  // Use projected stroke ends (not extremes) so a little overshoot is OK.
  const ta = dot2(d, sub2(pts[0], c));
  const tb = dot2(d, sub2(pts[n - 1], c));
  return { p: c, d, maxErr, rmsErr: Math.sqrt(sq / n), a: add2(c, scale2(d, ta)), b: add2(c, scale2(d, tb)) };
}

export interface CircleFit {
  c: Vec2;
  r: number;
  rmsErr: number;
  maxErr: number;
}

/**
 * Algebraic (Kåsa) circle fit followed by a few Gauss–Newton refinements of
 * the geometric error. Returns null for degenerate input.
 */
export function fitCircle(pts: Vec2[]): CircleFit | null {
  const n = pts.length;
  if (n < 3) return null;
  // Centre the data for numerical stability.
  let mx = 0, my = 0;
  for (const p of pts) { mx += p[0]; my += p[1]; }
  mx /= n; my /= n;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const p of pts) {
    const u = p[0] - mx, v = p[1] - my;
    suu += u * u; svv += v * v; suv += u * v;
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < EPS) return null;
  const bu = 0.5 * (suuu + suvv);
  const bv = 0.5 * (svvv + svuu);
  let cx = (bu * svv - bv * suv) / det;
  let cy = (bv * suu - bu * suv) / det;
  let r = Math.sqrt(cx * cx + cy * cy + (suu + svv) / n);
  cx += mx; cy += my;

  // Geometric refinement.
  for (let it = 0; it < 8; it++) {
    let j11 = 0, j12 = 0, j13 = 0, j22 = 0, j23 = 0, j33 = 0, g1 = 0, g2 = 0, g3 = 0;
    for (const p of pts) {
      const dx = cx - p[0], dy = cy - p[1];
      const di = Math.hypot(dx, dy);
      if (di < EPS) continue;
      const res = di - r;
      const a = dx / di, b = dy / di, c = -1;
      j11 += a * a; j12 += a * b; j13 += a * c; j22 += b * b; j23 += b * c; j33 += c * c;
      g1 += a * res; g2 += b * res; g3 += c * res;
    }
    const sol = solve3(j11, j12, j13, j22, j23, j33, -g1, -g2, -g3);
    if (!sol) break;
    cx += sol[0]; cy += sol[1]; r += sol[2];
    if (Math.abs(sol[0]) + Math.abs(sol[1]) + Math.abs(sol[2]) < 1e-9 * (1 + r)) break;
  }
  if (!isFinite(r) || r <= 0) return null;
  let sq = 0, maxErr = 0;
  for (const p of pts) {
    const e = Math.abs(Math.hypot(p[0] - cx, p[1] - cy) - r);
    sq += e * e;
    if (e > maxErr) maxErr = e;
  }
  return { c: [cx, cy], r, rmsErr: Math.sqrt(sq / n), maxErr };
}

function solve3(a: number, b: number, c: number, d: number, e: number, f: number, x: number, y: number, z: number): [number, number, number] | null {
  // Symmetric 3x3 [[a b c][b d e][c e f]] * s = [x y z]
  const det = a * (d * f - e * e) - b * (b * f - c * e) + c * (b * e - c * d);
  if (Math.abs(det) < 1e-14) return null;
  const s0 = (x * (d * f - e * e) - b * (y * f - e * z) + c * (y * e - d * z)) / det;
  const s1 = (a * (y * f - e * z) - x * (b * f - c * e) + c * (b * z - y * c)) / det;
  const s2 = (a * (d * z - y * e) - b * (b * z - y * c) + x * (b * e - c * d)) / det;
  return [s0, s1, s2];
}

/**
 * ShortStraw corner detection on an evenly resampled path. Returns indices
 * (always including first and last).
 */
export function findCorners(pts: Vec2[], window = 3, threshold = 0.95): number[] {
  const n = pts.length;
  if (n < window * 2 + 2) return [0, n - 1];
  const straws = new Array<number>(n).fill(Infinity);
  for (let i = window; i < n - window; i++) straws[i] = dist2(pts[i - window], pts[i + window]);
  const sorted = straws.slice(window, n - window).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const t = median * threshold;
  const corners = [0];
  for (let i = window; i < n - window; i++) {
    if (straws[i] < t) {
      let localMin = Infinity, idx = i;
      while (i < n - window && straws[i] < t) {
        if (straws[i] < localMin) { localMin = straws[i]; idx = i; }
        i++;
      }
      corners.push(idx);
    }
  }
  corners.push(n - 1);

  // Post-process: merge corners that are too close and drop ones on straight runs.
  const isLine = (i0: number, i1: number) => {
    const direct = dist2(pts[i0], pts[i1]);
    const path = pathLength(pts.slice(i0, i1 + 1));
    return path < EPS || direct / path > 0.95;
  };
  let changed = true;
  let cs = corners;
  while (changed) {
    changed = false;
    for (let k = 1; k < cs.length - 1; k++) {
      if (isLine(cs[k - 1], cs[k + 1])) {
        cs = cs.slice(0, k).concat(cs.slice(k + 1));
        changed = true;
        break;
      }
    }
  }
  const filtered = [cs[0]];
  for (let k = 1; k < cs.length; k++) {
    if (cs[k] - filtered[filtered.length - 1] >= Math.max(2, window - 1) || k === cs.length - 1) filtered.push(cs[k]);
  }
  if (filtered.length >= 2 && filtered[filtered.length - 1] - filtered[filtered.length - 2] < 2 && filtered.length > 2) {
    filtered.splice(filtered.length - 2, 1);
  }
  return filtered;
}

/** Fraction of 2π turned by the path around its centroid (≈1 for a full loop). */
export function windingCoverage(pts: Vec2[], c: Vec2): number {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = sub2(pts[i - 1], c), b = sub2(pts[i], c);
    total += Math.atan2(cross2(a, b), dot2(a, b));
  }
  return Math.abs(total) / (Math.PI * 2);
}

export function signedArea(pts: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}
