import {
  Vec2, Vec3, add3, sub3, scale3, dot3, cross3, norm3, rotateAxis3, clean3, len3,
} from './vec';

/**
 * A work plane: an origin plus two orthonormal in-plane axes.
 * Entities live in 2D (u, v) coordinates on a frame.
 */
export interface Frame {
  origin: Vec3;
  x: Vec3;
  y: Vec3;
}

export const frameNormal = (f: Frame): Vec3 => cross3(f.x, f.y);

export function to3D(f: Frame, p: Vec2): Vec3 {
  return [
    f.origin[0] + f.x[0] * p[0] + f.y[0] * p[1],
    f.origin[1] + f.x[1] * p[0] + f.y[1] * p[1],
    f.origin[2] + f.x[2] * p[0] + f.y[2] * p[1],
  ];
}

export function to2D(f: Frame, p: Vec3): Vec2 {
  const d = sub3(p, f.origin);
  return [dot3(d, f.x), dot3(d, f.y)];
}

/** Signed distance of a 3D point from the plane. */
export function planeDistance(f: Frame, p: Vec3): number {
  return dot3(sub3(p, f.origin), frameNormal(f));
}

/** Orthogonal projection of a 3D point onto the plane. */
export function projectToPlane(f: Frame, p: Vec3): Vec3 {
  const n = frameNormal(f);
  return sub3(p, scale3(n, dot3(sub3(p, f.origin), n)));
}

/** Ray–plane intersection. Returns null when parallel or behind. */
export function rayPlane(f: Frame, origin: Vec3, dir: Vec3): Vec3 | null {
  const n = frameNormal(f);
  const denom = dot3(n, dir);
  if (Math.abs(denom) < 1e-9) return null;
  const t = dot3(sub3(f.origin, origin), n) / denom;
  if (t < 0) return null;
  return add3(origin, scale3(dir, t));
}

export function cloneFrame(f: Frame): Frame {
  return { origin: [...f.origin], x: [...f.x], y: [...f.y] };
}

export function framesEqual(a: Frame, b: Frame, tol = 1e-6): boolean {
  const close = (p: Vec3, q: Vec3) => len3(sub3(p, q)) < tol;
  return close(a.origin, b.origin) && close(a.x, b.x) && close(a.y, b.y);
}

/** True if both frames describe the same geometric plane (orientation may differ). */
export function coplanar(a: Frame, b: Frame, tol = 1e-4): boolean {
  const na = frameNormal(a);
  const nb = frameNormal(b);
  if (len3(cross3(na, nb)) > tol) return false;
  return Math.abs(planeDistance(a, b.origin)) < tol;
}

/** Map a 2D point from one coplanar frame into another. */
export function remap2D(from: Frame, to: Frame, p: Vec2): Vec2 {
  return to2D(to, to3D(from, p));
}

// World is Y-up (three.js). Presets named like engineering views.
export type PresetName = 'top' | 'front' | 'right';

export const PRESETS: Record<PresetName, Frame> = {
  // Ground plane, normal +Y. u = +X, v = -Z so that looking down from above, v points "up" the screen.
  top: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, -1] },
  // Front plane, normal +Z.
  front: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
  // Right plane, normal +X.
  right: { origin: [0, 0, 0], x: [0, 0, -1], y: [0, 1, 0] },
};

export function presetFrame(name: PresetName, origin: Vec3 = [0, 0, 0]): Frame {
  const p = PRESETS[name];
  return { origin: [...origin], x: [...p.x], y: [...p.y] };
}

/** Move the frame along its normal. */
export function offsetFrame(f: Frame, d: number): Frame {
  const n = frameNormal(f);
  return { origin: add3(f.origin, scale3(n, d)), x: [...f.x], y: [...f.y] };
}

/** Rotate the frame around one of its own in-plane axes (through its origin). */
export function rotateFrame(f: Frame, axis: 'x' | 'y' | 'n', angle: number, pivot?: Vec3): Frame {
  const k = axis === 'x' ? f.x : axis === 'y' ? f.y : frameNormal(f);
  const p = pivot ?? f.origin;
  const o = add3(p, rotateAxis3(sub3(f.origin, p), k, angle));
  return {
    origin: clean3(o),
    x: clean3(norm3(rotateAxis3(f.x, k, angle))),
    y: clean3(norm3(rotateAxis3(f.y, k, angle))),
  };
}

/**
 * Build a frame containing the 3D segment a→b. The plane is rotated about
 * the segment so that its normal is as close as possible to `preferNormal`.
 */
export function frameThroughLine(a: Vec3, b: Vec3, preferNormal: Vec3): Frame {
  const x = norm3(sub3(b, a));
  // Remove the component of preferNormal along x.
  let n = sub3(preferNormal, scale3(x, dot3(preferNormal, x)));
  if (len3(n) < 1e-6) {
    // preferNormal parallel to line: pick any perpendicular.
    n = Math.abs(x[1]) < 0.9 ? cross3(x, [0, 1, 0]) : cross3(x, [1, 0, 0]);
  }
  n = norm3(n);
  const y = norm3(cross3(n, x));
  return { origin: [...a], x: clean3(x), y: clean3(y) };
}

/** Frame through three points (origin at a, x toward b). Null if collinear. */
export function frameFrom3Points(a: Vec3, b: Vec3, c: Vec3): Frame | null {
  const x = norm3(sub3(b, a));
  const n = cross3(sub3(b, a), sub3(c, a));
  if (len3(n) < 1e-6) return null;
  const nn = norm3(n);
  const y = norm3(cross3(nn, x));
  return { origin: [...a], x: clean3(x), y: clean3(y) };
}

/** Frame with the given normal through point p, in-plane axes chosen to be "nice". */
export function frameFromNormal(p: Vec3, normal: Vec3): Frame {
  const n = norm3(normal);
  // Prefer world-up as in-plane y when the plane is vertical, otherwise world -Z.
  const up: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [0, 0, -1];
  let x = cross3(up, n);
  x = norm3(x);
  const y = norm3(cross3(n, x));
  return { origin: [...p], x: clean3(x), y: clean3(y) };
}

/** Axis-snap a direction to the nearest world axis if within `tolDeg`. */
export function snapDirToAxis(d: Vec3, tolDeg = 3): Vec3 {
  const axes: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 0, -1]];
  const cosTol = Math.cos((tolDeg * Math.PI) / 180);
  for (const a of axes) if (dot3(d, a) > cosTol) return a;
  return d;
}

/** Rotate a frame about the 3D line through `p` with unit direction `d`. */
export function rotateAboutLine(f: Frame, p: Vec3, d: Vec3, angle: number): Frame {
  const k = norm3(d);
  return {
    origin: clean3(add3(p, rotateAxis3(sub3(f.origin, p), k, angle))),
    x: clean3(norm3(rotateAxis3(f.x, k, angle))),
    y: clean3(norm3(rotateAxis3(f.y, k, angle))),
  };
}

/** Same plane, seen from the other side (u mirrored, v kept). */
export function flipFrame(f: Frame): Frame {
  return { origin: [...f.origin], x: scale3(f.x, -1), y: [...f.y] };
}

/**
 * Turn the frame about its normal so one in-plane axis runs along `dir`
 * (projected into the plane). Of the four choices, the one closest to the
 * current u axis wins, so the grid doesn't jump around needlessly.
 */
export function alignInPlane(f: Frame, dir: Vec3): Frame {
  const n = frameNormal(f);
  const d0 = sub3(dir, scale3(n, dot3(dir, n)));
  if (len3(d0) < 1e-9) return f;
  const d = norm3(d0);
  const p = cross3(n, d);
  const cands: Vec3[] = [d, scale3(d, -1), p, scale3(p, -1)];
  let x = cands[0];
  for (const c of cands) if (dot3(c, f.x) > dot3(x, f.x)) x = c;
  return { origin: [...f.origin], x: clean3(x), y: clean3(norm3(cross3(n, x))) };
}

/**
 * Orient a new plane for comfortable drawing: its v axis points up (world +Y)
 * where possible, and its normal faces the camera.
 */
export function alignToView(f: Frame, cam: Vec3): Frame {
  let { x, y } = f;
  // v up: flipping y alone would mirror the frame, so flip x too (180° turn about the normal).
  if (y[1] < -1e-6) { x = scale3(x, -1); y = scale3(y, -1); }
  const g: Frame = { origin: f.origin, x, y };
  if (dot3(sub3(cam, f.origin), frameNormal(g)) >= 0) return g;
  // Face the camera: mirror the u axis (normal flips, v stays up).
  return { origin: f.origin, x: scale3(x, -1), y };
}
