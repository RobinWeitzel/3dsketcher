// Entity-level helpers: extrusion expansion, render strokes and rigid transforms.

import { Vec2, Vec3, add3, sub3, scale3, dot3, cross3, norm3, len3, rotateAxis3 } from './vec';
import { Frame, frameNormal, offsetFrame, to3D } from './frame';
import { sampleShape, keyPoints } from './curves';
import { dimGraphics } from './dims';
import { isDimension, type Entity, type Shape } from '../model/types';

/** Is the profile closed (so an extrusion has caps)? */
export function isClosed(s: Shape): boolean {
  return s.type === 'circle' || ((s.type === 'polyline' || s.type === 'spline') && s.closed);
}

export function canExtrude(e: Entity): boolean {
  return !isDimension(e) && e.type !== 'freehand';
}

/** Points along the profile where the side edges of an extrusion are drawn. */
export function extrusionEdgePoints(e: Entity): Vec2[] {
  switch (e.type) {
    case 'line': return [e.a, e.b];
    case 'polyline': return e.pts;
    case 'circle': return keyPoints(e).filter((k) => k.kind === 'quadrant').map((k) => k.p);
    case 'arc': return keyPoints(e).filter((k) => k.kind === 'endpoint').map((k) => k.p);
    case 'spline': {
      if (!e.closed) return [e.pts[0], e.pts[e.pts.length - 1]];
      const pts = sampleShape(e);
      const step = Math.max(1, Math.floor(pts.length / 6));
      return pts.filter((_, i) => i % step === 0 && i < pts.length - 1);
    }
    default: return [];
  }
}

/** A frame for a straight edge from p along direction d (length along +x). */
function edgeFrame(p: Vec3, d: Vec3, hint: Vec3): Frame {
  const x = norm3(d);
  let y = cross3(hint, x);
  if (len3(y) < 1e-6) y = cross3([0, 1, 0], x);
  if (len3(y) < 1e-6) y = cross3([1, 0, 0], x);
  return { origin: p, x, y: norm3(y) };
}

/**
 * Expand an entity into plain entities (no `extrude`): the profile, its
 * offset copy and the side edges. Virtual entities keep the parent id so
 * picking and snapping resolve to the real entity.
 */
export function expand(e: Entity): Entity[] {
  if (!e.extrude) return [e];
  const base: Entity = { ...e, extrude: undefined };
  const top: Entity = { ...base, plane: offsetFrame(e.plane, e.extrude) };
  const n = frameNormal(e.plane);
  const out: Entity[] = [base, top];
  for (const p of extrusionEdgePoints(e)) {
    const p3 = to3D(e.plane, p);
    out.push({
      ...base, type: 'line', a: [0, 0], b: [Math.abs(e.extrude), 0],
      plane: edgeFrame(p3, scale3(n, Math.sign(e.extrude)), e.plane.x),
    } as Entity);
  }
  return out;
}

/** Polylines (in the entity's plane) that make up its drawing. */
export function strokes(e: Shape): Vec2[][] {
  const d = dimGraphics(e);
  if (d) return d.lines;
  return [sampleShape(e)];
}

// ── Rigid transforms (applied to the frame, so 2D params stay untouched) ──

export type Xform = (p: Vec3) => Vec3;
export type XformDir = (d: Vec3) => Vec3;

function transformFrame(f: Frame, pt: Xform, dir: XformDir): Frame {
  return { origin: pt(f.origin), x: dir(f.x), y: dir(f.y) };
}

export function translateEntity<T extends Entity>(e: T, d: Vec3): T {
  return { ...e, plane: transformFrame(e.plane, (p) => add3(p, d), (v) => v) };
}

export function rotateEntity<T extends Entity>(e: T, pivot: Vec3, axis: Vec3, angle: number): T {
  const k = norm3(axis);
  return {
    ...e,
    plane: transformFrame(e.plane, (p) => add3(pivot, rotateAxis3(sub3(p, pivot), k, angle)), (v) => rotateAxis3(v, k, angle)),
  };
}

/**
 * Mirror across the plane through `p` with normal `m`. The frame becomes
 * left-handed (its normal flips) but the 2D parameters stay valid; an
 * extrusion therefore keeps pointing the mirrored way.
 */
export function mirrorEntity<T extends Entity>(e: T, p: Vec3, m: Vec3): T {
  const n = norm3(m);
  const refl = (v: Vec3) => sub3(v, scale3(n, 2 * dot3(v, n)));
  const out = { ...e, plane: transformFrame(e.plane, (q) => add3(p, refl(sub3(q, p))), refl) };
  // A mirrored frame has the opposite normal; keep the extrusion on the mirrored side.
  if (out.extrude) out.extrude = -out.extrude;
  return out;
}
