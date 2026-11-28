import { sub3, cross3, norm3, type Vec2, type Vec3 } from '../geom/vec';
import { to3D, frameNormal, type Frame, frameThroughLine } from '../geom/frame';
import type { Entity } from '../model/types';
import type { SnapKind } from '../snap/snap';
import type { ToolContext } from './tool';

export interface Picked3D { p: Vec3; kind: SnapKind }

/** A 3D point: key points anywhere in the model first, then the active plane (snapped). */
export function pickPoint(ctx: ToolContext, px: Vec2, exclude?: Set<string>): Picked3D | null {
  const k = ctx.snapSuspended() ? null : ctx.snap.pick3D(px, 14);
  if (k && !exclude?.has(k.id)) return { p: k.p, kind: k.kind };
  const s = ctx.snapAt(px, { exclude });
  return s ? { p: s.p3, kind: s.res.kind } : null;
}

export interface Segment3 { e: Entity; index: number; a: Vec3; b: Vec3 }

/** Straight segments of lines and polylines (index -1 for a line). */
export function segmentsOf(e: Entity): Segment3[] {
  if (e.extrude) return [];
  if (e.type === 'line') return [{ e, index: -1, a: to3D(e.plane, e.a), b: to3D(e.plane, e.b) }];
  if (e.type === 'polyline') {
    const n = e.pts.length;
    const out: Segment3[] = [];
    for (let i = 0; i < (e.closed ? n : n - 1); i++) {
      out.push({ e, index: i, a: to3D(e.plane, e.pts[i]), b: to3D(e.plane, e.pts[(i + 1) % n]) });
    }
    return out;
  }
  return [];
}

/** The segment of a line/polyline nearest to a screen point. */
export function segmentUnder(ctx: ToolContext, e: Entity, px: Vec2): Segment3 | null {
  let best: Segment3 | null = null;
  let bd = Infinity;
  for (const s of segmentsOf(e)) {
    const sa = ctx.vp.project(s.a), sb = ctx.vp.project(s.b);
    if (!sa || !sb) continue;
    const d = segDist(px, sa, sb);
    if (d < bd) { bd = d; best = s; }
  }
  return best;
}

/** Mirror plane through a segment, perpendicular to the segment's own plane. */
export function mirrorPlaneFromSegment(s: Segment3): { p: Vec3; n: Vec3 } {
  const d = norm3(sub3(s.b, s.a));
  return { p: s.a, n: norm3(cross3(d, frameNormal(s.e.plane))) };
}

/** A plane for an annotation between two 3D points, close to the active plane. */
export function planeForPoints(active: Frame, a: Vec3, b: Vec3): Frame {
  return frameThroughLine(a, b, frameNormal(active));
}

export function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
