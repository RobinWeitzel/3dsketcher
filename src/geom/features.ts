// Extrusion features: profile resolution, linking to the sketch, extents and
// the virtual edges used for snapping, picking and highlighting.

import { Vec2, Vec3, scale3 } from './vec';
import { Frame, frameNormal, offsetFrame, to3D, coplanar } from './frame';
import { sampleShape } from './curves';
import { findRegions, regionAt, interiorPoint, pointInRegion, pointInLoop, signedArea, type Region, type RegionInput } from './regions';
import { toPlane } from '../snap/snap';
import type { Entity, ExtrusionEntity, ProfileLoop, Extent } from '../model/types';

/** Sketch curves that can bound a region or be extruded as a surface. */
export function isProfileCurve(e: Entity): boolean {
  return (e.type === 'line' || e.type === 'polyline' || e.type === 'circle' || e.type === 'arc' || e.type === 'spline')
    && e.style.kind !== 'construction';
}

/** Coplanar profile curves, mapped into the plane's 2D coordinates. */
export function regionInputs(ents: Iterable<Entity>, plane: Frame): RegionInput[] {
  const out: RegionInput[] = [];
  for (const e of ents) if (isProfileCurve(e) && coplanar(e.plane, plane)) out.push({ id: e.id, shape: toPlane(e, plane) });
  return out;
}

export function loopsFromRegion(r: Region): ProfileLoop[] {
  return [r.outer, ...r.holes].map((pts, i) => (r.circles[i] ? { pts, circle: r.circles[i]! } : { pts }));
}

/** Net area of closed loops (outer minus holes). */
export function loopsArea(loops: ProfileLoop[]): number {
  if (!loops.length) return 0;
  return Math.abs(signedArea(loops[0].pts)) - loops.slice(1).reduce((s, l) => s + Math.abs(signedArea(l.pts)), 0);
}

export function loopsEqual(a: ProfileLoop[], b: ProfileLoop[], tol = 1e-6): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const p = a[i].pts, q = b[i].pts;
    if (p.length !== q.length) return false;
    for (let k = 0; k < p.length; k++) if (Math.abs(p[k][0] - q[k][0]) > tol || Math.abs(p[k][1] - q[k][1]) > tol) return false;
  }
  return true;
}

/**
 * Find a feature's profile again from the current sketch. First from its own
 * source curves; failing that, from any coplanar curves around the seed whose
 * region is about the same size (so a trim or fillet that replaced the source
 * curves still works). Otherwise the cached loops are kept and the feature is
 * marked broken.
 */
export function resolveProfile(f: ExtrusionEntity, all: Map<string, Entity>): { loops: ProfileLoop[]; sources: string[]; seed: Vec2; broken: boolean } {
  const keep = { loops: f.loops, sources: f.sources, seed: f.seed, broken: true };
  if (!f.closed) {
    const src = all.get(f.sources[0] ?? '');
    if (!src || !isProfileCurve(src) || !coplanar(src.plane, f.plane)) return keep;
    const shape = toPlane(src, f.plane);
    let pts = sampleShape(shape);
    if (shape.type === 'polyline' && shape.closed) pts = pts.slice(0, -1);
    return { loops: [{ pts }], sources: [src.id], seed: f.seed, broken: false };
  }
  const own = f.sources.map((id) => all.get(id)).filter(Boolean) as Entity[];
  let r = regionAt(findRegions(regionInputs(own, f.plane)), f.seed);
  if (!r) {
    const cached = loopsArea(f.loops);
    const cand = regionAt(findRegions(regionInputs(all.values(), f.plane)), f.seed);
    if (cand && Math.abs(cand.area - cached) <= 0.3 * cached) r = cand;
  }
  if (!r) return keep;
  return { loops: loopsFromRegion(r), sources: r.sources, seed: pointInRegion(f.seed, r) ? f.seed : interiorPoint(r), broken: false };
}

/**
 * Bring features up to date after `changed` entities were edited, added or
 * removed. Returns the features to replace (before/after).
 */
export function regenerate(all: Map<string, Entity>, changed: Set<string>): { before: Entity[]; after: Entity[] } {
  const before: Entity[] = [], after: Entity[] = [];
  for (const e of all.values()) {
    if (e.type !== 'extrusion' || changed.has(e.id)) continue;
    if (!e.sources.some((id) => changed.has(id))) continue;
    const r = resolveProfile(e, all);
    const same = loopsEqual(r.loops, e.loops) && r.broken === !!e.broken
      && r.sources.length === e.sources.length && r.sources.every((s) => e.sources.includes(s));
    if (same) continue;
    before.push(e);
    after.push({ ...e, loops: r.loops, sources: r.sources, seed: r.seed, broken: r.broken || undefined });
  }
  return { before, after };
}

// ── Extents ────────────────────────────────────────────────

/** Start and end along the plane normal (start < end). `far` is used for "through all". */
export function featureRange(e: { extent: Extent }, far: number): [number, number] {
  const x = e.extent;
  if (x.type === 'depth') return [Math.min(0, x.d), Math.max(0, x.d)];
  if (x.type === 'symmetric') return [-Math.abs(x.d) / 2, Math.abs(x.d) / 2];
  return x.dir > 0 ? [0, far] : [-far, 0];
}

/** The end the extrusion grows toward (where a "top" face is). */
export function farEnd(e: { extent: Extent }, far: number): number {
  const x = e.extent;
  if (x.type === 'depth') return x.d;
  if (x.type === 'symmetric') return Math.abs(x.d) / 2;
  return x.dir * far;
}

export function flipExtent(x: Extent): Extent {
  if (x.type === 'depth') return { type: 'depth', d: -x.d };
  if (x.type === 'throughAll') return { type: 'throughAll', dir: x.dir > 0 ? -1 : 1 };
  return x;
}

export function describeExtrusion(e: ExtrusionEntity): string {
  const word = e.op === 'cut' ? 'Cut' : e.op === 'surface' ? 'Surface' : 'Extrusion';
  const x = e.extent;
  const mm = (v: number) => `${+Math.abs(v).toFixed(2)} mm`;
  const how = x.type === 'throughAll' ? 'through all' : x.type === 'symmetric' ? `${mm(x.d)} symmetric` : mm(x.d);
  return `${word} ${how}${e.broken ? ' · sketch changed, using last shape' : ''}`;
}

// ── Virtual edges ──────────────────────────────────────────

/**
 * Plain entities outlining an extrusion: its profile loops at both ends and
 * edges along sharp corners. Used for snapping, picking, lasso and highlight
 * (the visible drawing comes from the evaluated solid). Through-all features
 * only get their sketch end.
 */
export function featureEdges(f: ExtrusionEntity, far = 0): Entity[] {
  const base = { id: f.id, layerId: f.layerId, style: f.style };
  const out: Entity[] = [];
  const [z0, z1] = featureRange(f, far);
  const ends = f.extent.type === 'throughAll' ? [0] : [z0, z1];
  const n = frameNormal(f.plane);
  for (const z of ends) {
    const plane = offsetFrame(f.plane, z);
    for (const l of f.loops) {
      if (l.circle) out.push({ ...base, plane, type: 'circle', c: l.circle.c, r: l.circle.r });
      else out.push({ ...base, plane, type: 'polyline', pts: l.pts, closed: f.closed });
    }
  }
  if (f.extent.type !== 'throughAll') {
    for (const l of f.loops) {
      const corners = l.circle
        ? [0, 1, 2, 3].map((i) => [l.circle!.c[0] + l.circle!.r * Math.cos((i * Math.PI) / 2), l.circle!.c[1] + l.circle!.r * Math.sin((i * Math.PI) / 2)] as Vec2)
        : sharpCorners(l.pts, f.closed);
      for (const p of corners) {
        const o: Vec3 = to3D(offsetFrame(f.plane, z0), p);
        out.push({ ...base, type: 'line', a: [0, 0], b: [z1 - z0, 0], plane: { origin: o, x: n, y: scale3(f.plane.x, 1) } });
      }
    }
  }
  return out;
}

/** Vertices where the outline turns by more than ~20° (plus the ends of open paths). */
export function sharpCorners(pts: Vec2[], closed: boolean): Vec2[] {
  const out: Vec2[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) { out.push(pts[i]); continue; }
    const a = pts[(i - 1 + n) % n], b = pts[i], c = pts[(i + 1) % n];
    const u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - b[0], c[1] - b[1]];
    const lu = Math.hypot(u[0], u[1]), lv = Math.hypot(v[0], v[1]);
    if (lu < 1e-9 || lv < 1e-9) continue;
    if ((u[0] * v[0] + u[1] * v[1]) / (lu * lv) < Math.cos((20 * Math.PI) / 180)) out.push(b);
  }
  return out;
}

// ── Creating features ──────────────────────────────────────

type BaseFields = Pick<Entity, 'id' | 'layerId' | 'style' | 'plane'>;

export function featureFromRegion(base: BaseFields, r: Region, op: 'add' | 'cut', extent: Extent): ExtrusionEntity {
  return { ...base, type: 'extrusion', op, extent, sources: r.sources, seed: interiorPoint(r), loops: loopsFromRegion(r), closed: true };
}

/** Open curve extruded into a thin wall. */
export function surfaceFromCurve(base: BaseFields, src: Entity, extent: Extent): ExtrusionEntity {
  const shape = toPlane(src, base.plane);
  let pts = sampleShape(shape);
  if (shape.type === 'polyline' && shape.closed) pts = pts.slice(0, -1);
  return { ...base, type: 'extrusion', op: 'surface', extent, sources: [src.id], seed: pts[0], loops: [{ pts }], closed: false };
}

/** Feature from fixed loops (e.g. a face of a solid), not linked to a sketch. */
export function featureFromLoops(base: BaseFields, loops: ProfileLoop[], op: 'add' | 'cut', extent: Extent): ExtrusionEntity {
  const r = { outer: loops[0].pts, holes: loops.slice(1).map((l) => l.pts) };
  return { ...base, type: 'extrusion', op, extent, sources: [], seed: interiorPoint(r), loops, closed: true };
}

/** Old files stored `extrude` on the profile entity itself. */
export function migrateLegacy(e: Entity & { extrude?: number }, newId: () => string): Entity[] {
  if (!e.extrude) return [e];
  const { extrude, ...rest } = e;
  const profile = rest as Entity;
  const base = { id: newId(), layerId: e.layerId, style: e.style, plane: e.plane };
  const extent: Extent = { type: 'depth', d: extrude };
  const regions = findRegions(regionInputs([{ ...profile, style: { ...profile.style, kind: 'solid' } }], e.plane));
  if (regions.length) {
    const r = regions.reduce((p, q) => (q.area > p.area ? q : p));
    return [profile, { ...featureFromRegion(base, r, 'add', extent), sources: [e.id] }];
  }
  if (isProfileCurve({ ...profile, style: { ...profile.style, kind: 'solid' } })) return [profile, surfaceFromCurve(base, profile, extent)];
  return [profile];
}

/**
 * Extrusions for a selection of sketch curves: closed areas become solids
 * (alternating nesting, so a circle inside a square makes a hole), and open
 * curves that bound no area become thin walls.
 */
export function featuresFromCurves(ents: Entity[], mkBase: (plane: Frame) => BaseFields, extent: Extent): ExtrusionEntity[] {
  const out: ExtrusionEntity[] = [];
  const groups: { plane: Frame; ents: Entity[] }[] = [];
  for (const e of ents) {
    if (!isProfileCurve(e)) continue;
    const g = groups.find((x) => coplanar(x.plane, e.plane));
    if (g) g.ents.push(e); else groups.push({ plane: e.plane, ents: [e] });
  }
  for (const g of groups) {
    const regions = findRegions(regionInputs(g.ents, g.plane));
    const used = new Set<string>();
    for (const r of regions) {
      const p = interiorPoint(r);
      const depth = regions.filter((q) => q !== r && pointInLoop(p, q.outer)).length;
      if (depth % 2) continue;
      r.sources.forEach((s) => used.add(s));
      out.push(featureFromRegion(mkBase(g.plane), r, 'add', extent));
    }
    for (const e of g.ents) {
      if (used.has(e.id) || regions.some((r) => r.sources.includes(e.id))) continue;
      out.push(surfaceFromCurve(mkBase(g.plane), e, extent));
    }
  }
  return out;
}


/** Copies with fresh ids; copied features point at the copies of their sources. */
export function cloneWithIds(ents: Entity[], newId: () => string): Entity[] {
  const ids = new Map(ents.map((e) => [e.id, newId()]));
  return ents.map((e) => {
    const c = { ...e, id: ids.get(e.id)! };
    if (c.type === 'extrusion') c.sources = c.sources.map((s) => ids.get(s) ?? s);
    return c;
  });
}

/** The entities plus the sketch curves their features are made from (so they move together). */
export function withSources(ents: Entity[], all: Map<string, Entity>): Entity[] {
  const out = new Map(ents.map((e) => [e.id, e]));
  for (const e of ents) if (e.type === 'extrusion') for (const s of e.sources) { const x = all.get(s); if (x) out.set(s, x); }
  return [...out.values()];
}
