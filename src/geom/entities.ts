// Entity-level helpers: extrusion expansion, render strokes and rigid transforms.

import { Vec2, Vec3, add3, sub3, scale3, dot3, norm3, rotateAxis3 } from './vec';
import { Frame } from './frame';
import { sampleShape } from './curves';
import { featureEdges, flipExtent } from './features';
import { dimGraphics } from './dims';
import { isDimension, type Entity, type Shape } from '../model/types';

/** Is the profile closed (so an extrusion has caps)? */
export function isClosed(s: Shape): boolean {
  return s.type === 'circle' || ((s.type === 'polyline' || s.type === 'spline') && s.closed);
}

export function canExtrude(e: Entity): boolean {
  return !isDimension(e) && e.type !== 'freehand' && e.type !== 'extrusion';
}

/**
 * Expand an entity into plain entities. Extrusions become their outline
 * (profile at both ends plus corner edges); virtual entities keep the parent
 * id so picking and snapping resolve to the real entity.
 */
export function expand(e: Entity): Entity[] {
  if (e.type === 'extrusion') return featureEdges(e, throughAllFar);
  return [e];
}

/** Length used for drawing the sketch end of "through all" features (set by the solid view). */
let throughAllFar = 1000;
export function setThroughAllFar(v: number) { throughAllFar = v; }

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
  if (out.type === 'extrusion') return { ...out, extent: flipExtent(out.extent) };
  return out;
}
