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
  /** Hole loops of a flat face. */
  holes?: Vec3[][];
  /** Features whose triangles make up this face (solids). */
  owners?: string[];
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

/** Faces of one sketch entity: the inside of a closed shape. Solids get their faces from the evaluated mesh (geom/solid.ts). */
export function entityFaces(e: Entity): Face[] {
  if (isDimension(e) || e.type === 'extrusion') return [];
  const prof = profile(e);
  if (!prof || !prof.closed || prof.pts.length < 3) return [];
  const base = prof.pts.map((p) => to3D(e.plane, p));
  return [{ entityId: e.id, kind: 'profile', outline: base, tris: capTris(prof.pts, base), normal: frameNormal(e.plane), outward: false, base: e.plane }];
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
export function rayFaces(faces: Iterable<Face>, o: Vec3, d: Vec3): { face: Face; p: Vec3; t: number; normal: Vec3 } | null {
  let best: { face: Face; p: Vec3; t: number; normal: Vec3 } | null = null;
  for (const face of faces) {
    const tr = face.tris;
    for (let i = 0; i + 2 < tr.length; i += 3) {
      const t = rayTriangle(o, d, tr[i], tr[i + 1], tr[i + 2]);
      if (t !== null && (!best || t < best.t)) {
        best = { face, p: add3(o, scale3(d, t)), t, normal: norm3(cross3(sub3(tr[i + 1], tr[i]), sub3(tr[i + 2], tr[i]))) };
      }
    }
  }
  if (best && dot3(best.normal, best.face.normal) < 0) best.normal = scale3(best.normal, -1);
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

function distToSeg(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub3(b, a);
  const l2 = dot3(ab, ab);
  const t = l2 > 0 ? Math.max(0, Math.min(1, dot3(sub3(p, a), ab) / l2)) : 0;
  return dist3(p, add3(a, scale3(ab, t)));
}

/** True if the segment a→b lies along the outline (its ends and middle are on outline edges). */
export function outlineHasEdge(loop: Vec3[], a: Vec3, b: Vec3, tol = 1e-3): boolean {
  const on = (p: Vec3) => {
    for (let i = 0; i < loop.length; i++) if (distToSeg(p, loop[i], loop[(i + 1) % loop.length]) < tol) return true;
    return false;
  };
  const m = scale3(add3(a, b), 0.5);
  return on(a) && on(b) && on(m);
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
export function frameOnFace(face: Face, hit: Vec3, cam: Vec3, hitNormal?: Vec3): Frame {
  let n = face.kind === 'curved' && hitNormal ? hitNormal : face.normal;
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
