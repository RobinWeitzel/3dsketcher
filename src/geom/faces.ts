// Faces of the model, for snapping the work plane onto them.
//
// Entities are wire geometry, so faces are derived: the sides and caps of an
// extruded profile, and the inside of a closed (non-extruded) profile.

import * as THREE from 'three';
import { Vec2, Vec3, add3, sub3, scale3, dot3, cross3, norm3, len3, dist3 } from './vec';
import { Frame, frameNormal, to3D, frameFromNormal, planeDistance, alignInPlane } from './frame';
import { sampleShape } from './curves';
import { isClosed } from './entities';
import { isDimension, type Entity } from '../model/types';

export interface Face {
  entityId: string;
  /** side: flat side of an extrusion · curved: a strip of a curved side · cap: end of a closed extrusion · profile: inside of a flat closed shape */
  kind: 'side' | 'curved' | 'cap' | 'profile';
  /** Planar outline, as a closed loop without the repeated first point. */
  outline: Vec3[];
  /** Triangles, three points each. */
  tris: Vec3[];
  /** Unit normal; points out of the solid when `outward`. */
  normal: Vec3;
  /** True when the normal is known to point outside (closed solids). */
  outward: boolean;
  /** Extrusion direction (unit) of side faces. */
  up?: Vec3;
  /** Axis of a circle/arc extrusion (point on the base plane, unit direction). */
  axis?: { p: Vec3; d: Vec3 };
  /** Plane of the profile the face was extruded from. */
  base?: Frame;
}

function signedArea(pts: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function profile(e: Entity): { pts: Vec2[]; closed: boolean; straight: boolean } | null {
  switch (e.type) {
    case 'line': return { pts: [e.a, e.b], closed: false, straight: true };
    case 'polyline': return { pts: e.pts, closed: e.closed, straight: true };
    case 'circle': case 'arc': case 'spline': {
      let pts = sampleShape(e);
      const closed = isClosed(e);
      const n = pts.length;
      if (closed && n > 1 && Math.hypot(pts[0][0] - pts[n - 1][0], pts[0][1] - pts[n - 1][1]) < 1e-9) pts = pts.slice(0, -1);
      return { pts, closed, straight: false };
    }
    default: return null;
  }
}

function capTris(loop2: Vec2[], loop3: Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  const tris = THREE.ShapeUtils.triangulateShape(loop2.map((p) => new THREE.Vector2(p[0], p[1])), []);
  for (const [a, b, c] of tris) out.push(loop3[a], loop3[b], loop3[c]);
  return out;
}

/** All faces of one entity. */
export function entityFaces(e: Entity): Face[] {
  if (isDimension(e)) return [];
  const prof = profile(e);
  if (!prof || prof.pts.length < 2) return [];
  const { pts, closed, straight } = prof;
  const f = e.plane;
  const n = frameNormal(f);
  const base = pts.map((p) => to3D(f, p));
  const out: Face[] = [];

  if (!e.extrude) {
    if (closed && pts.length >= 3) {
      out.push({ entityId: e.id, kind: 'profile', outline: base, tris: capTris(pts, base), normal: n, outward: false, base: f });
    }
    return out;
  }

  const up = scale3(n, Math.sign(e.extrude));
  const top = base.map((p) => add3(p, scale3(n, e.extrude!)));
  const area = closed ? signedArea(pts) : 0;
  const axis = e.type === 'circle' || e.type === 'arc' ? { p: to3D(f, e.c), d: up } : undefined;
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % pts.length;
    const t: Vec2 = [pts[j][0] - pts[i][0], pts[j][1] - pts[i][1]];
    if (Math.hypot(t[0], t[1]) < 1e-9) continue;
    // Counter-clockwise loops have the outside on the right of the travel direction.
    const o: Vec2 = area > 0 ? [t[1], -t[0]] : [-t[1], t[0]];
    const normal = norm3(add3(scale3(f.x, o[0]), scale3(f.y, o[1])));
    out.push({
      entityId: e.id, kind: straight ? 'side' : 'curved',
      outline: [base[i], base[j], top[j], top[i]],
      tris: [base[i], base[j], top[j], base[i], top[j], top[i]],
      normal, outward: closed, up, axis, base: f,
    });
  }
  if (closed && pts.length >= 3) {
    out.push({ entityId: e.id, kind: 'cap', outline: base, tris: capTris(pts, base), normal: scale3(up, -1), outward: true, base: f });
    out.push({ entityId: e.id, kind: 'cap', outline: top, tris: capTris(pts, top), normal: up, outward: true, base: f });
  }
  return out;
}

/** Ray–triangle intersection (both sides). Returns the ray parameter. */
export function rayTriangle(o: Vec3, d: Vec3, a: Vec3, b: Vec3, c: Vec3): number | null {
  const e1 = sub3(b, a), e2 = sub3(c, a);
  const p = cross3(d, e2);
  const det = dot3(e1, p);
  if (Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  const s = sub3(o, a);
  const u = dot3(s, p) * inv;
  if (u < -1e-9 || u > 1 + 1e-9) return null;
  const q = cross3(s, e1);
  const v = dot3(d, q) * inv;
  if (v < -1e-9 || u + v > 1 + 1e-9) return null;
  const t = dot3(e2, q) * inv;
  return t > 1e-9 ? t : null;
}

/** Nearest face hit by a ray. */
export function rayFaces(faces: Iterable<Face>, o: Vec3, d: Vec3): { face: Face; p: Vec3; t: number } | null {
  let best: { face: Face; p: Vec3; t: number } | null = null;
  for (const face of faces) {
    const tr = face.tris;
    for (let i = 0; i + 2 < tr.length; i += 3) {
      const t = rayTriangle(o, d, tr[i], tr[i + 1], tr[i + 2]);
      if (t !== null && (!best || t < best.t)) best = { face, p: add3(o, scale3(d, t)), t };
    }
  }
  return best;
}

/** Index of the outline vertex nearest to p. */
function nearestVertex(loop: Vec3[], p: Vec3): number {
  let bi = 0;
  for (let i = 1; i < loop.length; i++) if (dist3(loop[i], p) < dist3(loop[bi], p)) bi = i;
  return bi;
}

/** Outline edge nearest to p, as its two end points. */
export function nearestEdge(loop: Vec3[], p: Vec3): [Vec3, Vec3] {
  let best: [Vec3, Vec3] = [loop[0], loop[1 % loop.length]];
  let bd = Infinity;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    const ab = sub3(b, a);
    const l2 = dot3(ab, ab);
    const t = l2 > 0 ? Math.max(0, Math.min(1, dot3(sub3(p, a), ab) / l2)) : 0;
    const d = dist3(p, add3(a, scale3(ab, t)));
    if (d < bd) { bd = d; best = [a, b]; }
  }
  return best;
}

/** True if a→b (either direction) is one of the outline's edges. */
export function outlineHasEdge(loop: Vec3[], a: Vec3, b: Vec3, tol = 1e-3): boolean {
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i], q = loop[(i + 1) % loop.length];
    if ((dist3(p, a) < tol && dist3(q, b) < tol) || (dist3(p, b) < tol && dist3(q, a) < tol)) return true;
  }
  return false;
}

function radial(axis: { p: Vec3; d: Vec3 }, p: Vec3): Vec3 | null {
  const w = sub3(p, axis.p);
  const r = sub3(w, scale3(axis.d, dot3(w, axis.d)));
  return len3(r) > 1e-9 ? norm3(r) : null;
}

/**
 * Work plane lying on a face. Solids get their outward normal; open faces face
 * the camera. Curved faces give the tangent plane at the hit point. The grid
 * is lined up with the face's edges, origin on the corner nearest the hit.
 */
export function frameOnFace(face: Face, hit: Vec3, cam: Vec3): Frame {
  let n = face.normal;
  let origin: Vec3;
  let dir: Vec3 | undefined = face.up;
  if (face.kind === 'curved') {
    if (face.axis) n = radial(face.axis, hit) ?? n;
    origin = face.base ? sub3(hit, scale3(frameNormal(face.base), planeDistance(face.base, hit))) : hit;
  } else {
    const i = nearestVertex(face.outline, hit);
    origin = face.outline[i];
    if (!dir) {
      const next = face.outline[(i + 1) % face.outline.length];
      dir = sub3(next, origin);
    }
  }
  if (!face.outward && dot3(sub3(cam, hit), n) < 0) n = scale3(n, -1);
  const f = frameFromNormal(origin, n);
  return dir ? alignInPlane(f, dir) : f;
}

/** For a curved face of a circle/arc: the plane through its axis and the hit point. */
export function frameThroughAxis(face: Face, hit: Vec3, cam: Vec3): Frame | null {
  if (!face.axis) return null;
  const r = radial(face.axis, hit);
  if (!r) return null;
  let n = norm3(cross3(r, face.axis.d));
  if (dot3(sub3(cam, face.axis.p), n) < 0) n = scale3(n, -1);
  return alignInPlane(frameFromNormal(face.axis.p, n), face.axis.d);
}
