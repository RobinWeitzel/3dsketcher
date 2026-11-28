// Small, allocation-light vector helpers on plain tuples.
// Plain tuples keep the geometry code free of three.js so it stays unit-testable
// and serialisable.

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

export const EPS = 1e-9;

// ── 2D ──────────────────────────────────────────────────────────

export const add2 = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
export const sub2 = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
export const scale2 = (a: Vec2, s: number): Vec2 => [a[0] * s, a[1] * s];
export const dot2 = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
export const cross2 = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];
export const len2 = (a: Vec2): number => Math.hypot(a[0], a[1]);
export const dist2 = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const lerp2 = (a: Vec2, b: Vec2, t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const mid2 = (a: Vec2, b: Vec2): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
export const perp2 = (a: Vec2): Vec2 => [-a[1], a[0]];
export const angle2 = (a: Vec2): number => Math.atan2(a[1], a[0]);
export const fromAngle = (t: number, r = 1): Vec2 => [Math.cos(t) * r, Math.sin(t) * r];
export const eq2 = (a: Vec2, b: Vec2, tol = 1e-6): boolean => dist2(a, b) <= tol;

export function norm2(a: Vec2): Vec2 {
  const l = len2(a);
  return l < EPS ? [0, 0] : [a[0] / l, a[1] / l];
}

export function rotate2(p: Vec2, angle: number, about: Vec2 = [0, 0]): Vec2 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const x = p[0] - about[0];
  const y = p[1] - about[1];
  return [about[0] + x * c - y * s, about[1] + x * s + y * c];
}

/** Normalise an angle to [0, 2π). */
export function normAngle(a: number): number {
  const t = a % (Math.PI * 2);
  return t < 0 ? t + Math.PI * 2 : t;
}

/** Smallest signed difference b - a in (-π, π]. */
export function angleDiff(a: number, b: number): number {
  let d = normAngle(b - a);
  if (d > Math.PI) d -= Math.PI * 2;
  return d;
}

export function pathLength(pts: Vec2[]): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += dist2(pts[i - 1], pts[i]);
  return l;
}

export interface BBox2 { min: Vec2; max: Vec2 }

export function bbox2(pts: Vec2[]): BBox2 {
  const min: Vec2 = [Infinity, Infinity];
  const max: Vec2 = [-Infinity, -Infinity];
  for (const p of pts) {
    if (p[0] < min[0]) min[0] = p[0];
    if (p[1] < min[1]) min[1] = p[1];
    if (p[0] > max[0]) max[0] = p[0];
    if (p[1] > max[1]) max[1] = p[1];
  }
  return { min, max };
}

// ── 3D ──────────────────────────────────────────────────────────

export const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale3 = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len3 = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const dist3 = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export function norm3(a: Vec3): Vec3 {
  const l = len3(a);
  return l < EPS ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l];
}

/** Rotate v around unit axis k by angle (Rodrigues). */
export function rotateAxis3(v: Vec3, k: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const kxv = cross3(k, v);
  const kdv = dot3(k, v);
  return [
    v[0] * c + kxv[0] * s + k[0] * kdv * (1 - c),
    v[1] * c + kxv[1] * s + k[1] * kdv * (1 - c),
    v[2] * c + kxv[2] * s + k[2] * kdv * (1 - c),
  ];
}

/** Round tiny float noise so axis-aligned frames stay exactly axis-aligned. */
export function clean3(a: Vec3): Vec3 {
  return a.map((x) => (Math.abs(x) < 1e-12 ? 0 : Math.abs(x - Math.round(x)) < 1e-12 ? Math.round(x) : x)) as Vec3;
}
