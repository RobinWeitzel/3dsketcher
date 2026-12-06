// Snapping for swinging the work plane about a hinge line.
//
// The plane starts with normal n0 and turns about the unit direction d (which
// lies in the plane). After turning by θ its normal is
//   n(θ) = n0·cos θ + (d × n0)·sin θ.

import { Vec3, sub3, dot3, cross3, len3 } from './vec';

export type HingeSnapReason = 'point' | 'face' | 'horizontal' | 'vertical' | 'step' | 'free';

const TAU = Math.PI * 2;

/** Wrap to (-π, π]. */
export function wrapPi(a: number): number {
  let x = ((a + Math.PI) % TAU + TAU) % TAU - Math.PI;
  if (x <= -Math.PI) x += TAU;
  return x;
}

/** Of θ and θ + π (both give the same plane), the one nearest to `near`. */
function nearestOfPair(theta: number, near: number): number {
  const a = near + wrapPi(theta - near);
  const b = near + wrapPi(theta + Math.PI - near);
  return Math.abs(a - near) <= Math.abs(b - near) ? a : b;
}

/** Solve a·cos θ + b·sin θ = 0 near `near`. */
function solveZero(a: number, b: number, near: number): number | null {
  if (Math.hypot(a, b) < 1e-9) return null;
  return nearestOfPair(Math.atan2(-a, b), near);
}

/** Angle that makes the plane pass through q (null if q is on the hinge). */
export function angleToContain(n0: Vec3, p: Vec3, d: Vec3, q: Vec3, near = 0): number | null {
  const w = sub3(q, p);
  const m = cross3(d, n0);
  const off = sub3(w, [d[0] * dot3(w, d), d[1] * dot3(w, d), d[2] * dot3(w, d)]);
  if (len3(off) < 1e-6) return null;
  return solveZero(dot3(w, n0), dot3(w, m), near);
}

/** Angle that makes the normal parallel to `target` (null if impossible about this hinge). */
export function angleToNormal(n0: Vec3, d: Vec3, target: Vec3, near = 0, tol = 1e-3): number | null {
  if (Math.abs(dot3(target, d)) > tol * len3(target)) return null;
  const m = cross3(d, n0);
  return nearestOfPair(Math.atan2(dot3(target, m), dot3(target, n0)), near);
}

const WORLD: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/** Angles where the plane is world-horizontal or contains a world axis (vertical walls etc.). */
export function worldAngles(n0: Vec3, d: Vec3, near: number): { angle: number; reason: HingeSnapReason }[] {
  const out: { angle: number; reason: HingeSnapReason }[] = [];
  const m = cross3(d, n0);
  for (const A of WORLD) {
    const isUp = A[1] === 1;
    // Normal along A: plane perpendicular to that axis.
    const t = angleToNormal(n0, d, A, near);
    if (t !== null) out.push({ angle: t, reason: isUp ? 'horizontal' : 'vertical' });
    // Plane contains A (n ⟂ A). Containing world up means a vertical plane.
    if (isUp) {
      const s = solveZero(dot3(A, n0), dot3(A, m), near);
      if (s !== null) out.push({ angle: s, reason: 'vertical' });
    }
  }
  return out;
}

export interface HingeSnapInput {
  /** Normal of the plane at the start of the turn. */
  n0: Vec3;
  /** Point on the hinge line. */
  p: Vec3;
  /** Unit direction of the hinge. */
  d: Vec3;
  /** Requested angle, relative to the start (radians). */
  angle: number;
  /** Angle step in radians, or null for none. */
  step: number | null;
  /** A key point under the pen: the plane swings through it. */
  point?: Vec3 | null;
  /** Normal of a flat face under the pen: the plane swings parallel to it. */
  faceNormal?: Vec3 | null;
  /** Tolerance for world orientations (radians). */
  worldTol?: number;
}

export function snapHingeAngle(o: HingeSnapInput): { angle: number; reason: HingeSnapReason } {
  if (o.point) {
    const a = angleToContain(o.n0, o.p, o.d, o.point, o.angle);
    if (a !== null) return { angle: a, reason: 'point' };
  }
  if (o.faceNormal) {
    const a = angleToNormal(o.n0, o.d, o.faceNormal, o.angle, 0.02);
    if (a !== null) return { angle: a, reason: 'face' };
  }
  const tol = o.worldTol ?? (3 * Math.PI) / 180;
  let best: { angle: number; reason: HingeSnapReason } | null = null;
  for (const c of worldAngles(o.n0, o.d, o.angle)) {
    const diff = Math.abs(c.angle - o.angle);
    if (diff <= tol && (!best || diff < Math.abs(best.angle - o.angle))) best = c;
  }
  if (best) return best;
  if (o.step && o.step > 0) return { angle: Math.round(o.angle / o.step) * o.step, reason: 'step' };
  return { angle: o.angle, reason: 'free' };
}
