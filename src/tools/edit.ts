import { add2, sub2, scale2, norm2, dist2, dot2, type Vec2 } from '../geom/vec';
import { arcSweep } from '../geom/curves';
import type { Entity } from '../model/types';
import { describeExtrusion } from '../geom/features';
import { ReplaceEntities } from '../commands/commands';
import { fmt, fmtAngle, type ToolContext } from './tool';

export function isRectangle(e: Entity): boolean {
  if (e.type !== 'polyline' || !e.closed || e.pts.length !== 4) return false;
  for (let i = 0; i < 4; i++) {
    const a = sub2(e.pts[(i + 3) % 4], e.pts[i]);
    const b = sub2(e.pts[(i + 1) % 4], e.pts[i]);
    if (Math.abs(dot2(norm2(a), norm2(b))) > 1e-6) return false;
  }
  return true;
}

/** Human readable size of an entity. */
export function describe(e: Entity): string {
  return describeShape(e);
}

function describeShape(e: Entity): string {
  switch (e.type) {
    case 'line': return `Line ${fmt(dist2(e.a, e.b))}`;
    case 'circle': return `Circle Ø ${fmt(e.r * 2)}`;
    case 'arc': return `Arc R ${fmt(e.r)} · ${fmtAngle(arcSweep(e.start, e.end))}`;
    case 'polyline':
      if (isRectangle(e)) return `Rectangle ${fmt(dist2(e.pts[0], e.pts[1])).replace(' mm', '')} × ${fmt(dist2(e.pts[1], e.pts[2]))}`;
      return `${e.closed ? 'Polygon' : 'Polyline'} · ${e.pts.length} points`;
    case 'spline': return e.closed ? 'Closed curve' : 'Curve';
    case 'freehand': return 'Freehand';
    case 'dimLinear': return `Dimension ${fmt(dist2(e.a, e.b))}`;
    case 'dimRadial': return `Dimension ${e.diameter ? 'Ø' : 'R'} ${fmt(e.diameter ? e.r * 2 : e.r)}`;
    case 'extrusion': return describeExtrusion(e);
  }
}

export function hasEditableSize(e: Entity): boolean {
  return e.type === 'line' || e.type === 'circle' || e.type === 'arc' || isRectangle(e) || e.type === 'extrusion';
}

/** Ask for a new extrusion depth. */
export async function editDepth(ctx: ToolContext, e: Entity): Promise<Entity | null> {
  if (e.type !== 'extrusion') return null;
  const cur = e.extent.type === 'throughAll' ? 10 : Math.abs(e.extent.d);
  const v = await ctx.ui.askNumber('Extrusion depth', round(cur), 'mm');
  if (v == null || v === 0) return null;
  const sign = e.extent.type === 'depth' ? Math.sign(e.extent.d) || 1 : e.extent.type === 'throughAll' ? e.extent.dir : 1;
  const extent = e.extent.type === 'symmetric' ? { type: 'symmetric' as const, d: Math.abs(v) } : { type: 'depth' as const, d: sign * v };
  const next = { ...e, extent };
  ctx.run(new ReplaceEntities([e], [next]));
  return next;
}

/** Ask for exact dimensions with the keypad and apply them to the entity. */
export async function editSize(ctx: ToolContext, e: Entity): Promise<Entity | null> {
  if (e.type === 'extrusion') return editDepth(ctx, e);
  let next: Entity | null = null;
  if (e.type === 'line') {
    const v = await ctx.ui.askNumber('Length', round(dist2(e.a, e.b)), 'mm');
    if (v == null || v <= 0) return null;
    const d = norm2(sub2(e.b, e.a));
    next = { ...e, b: add2(e.a, scale2(d, v)) };
  } else if (e.type === 'circle') {
    const v = await ctx.ui.askNumber('Diameter', round(e.r * 2), 'mm');
    if (v == null || v <= 0) return null;
    next = { ...e, r: v / 2 };
  } else if (e.type === 'arc') {
    const v = await ctx.ui.askNumber('Radius', round(e.r), 'mm');
    if (v == null || v <= 0) return null;
    next = { ...e, r: v };
  } else if (e.type === 'polyline' && isRectangle(e)) {
    const [p0, p1, , p3] = e.pts;
    const w = await ctx.ui.askNumber('Width', round(dist2(p0, p1)), 'mm');
    if (w == null || w <= 0) return null;
    const h = await ctx.ui.askNumber('Height', round(dist2(p0, p3)), 'mm');
    if (h == null || h <= 0) return null;
    const ux = norm2(sub2(p1, p0)), uy = norm2(sub2(p3, p0));
    const q1 = add2(p0, scale2(ux, w));
    const q3 = add2(p0, scale2(uy, h));
    const q2: Vec2 = add2(q1, scale2(uy, h));
    next = { ...e, pts: [p0, q1, q2, q3] };
  }
  if (!next) return null;
  ctx.run(new ReplaceEntities([e], [next]));
  return next;
}

const round = (v: number) => Math.round(v * 100) / 100;
