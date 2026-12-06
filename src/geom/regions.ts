// Closed regions formed by sketch curves on one plane.
//
// All curves are sampled into segments, split where they cross or touch, and
// joined into a planar graph. Its faces are the smallest closed loops; a
// separate group of curves lying inside a loop becomes a hole of it. This is
// how a rectangle made of four loose lines, or a plate with a circular hole,
// becomes one extrudable region.

import { Vec2 } from './vec';
import { sampleShape } from './curves';
import type { Shape } from '../model/types';

export interface RegionInput { id: string; shape: Shape }

export interface Region {
  /** Outer loop, counter-clockwise, without the repeated first point. */
  outer: Vec2[];
  /** Hole loops, clockwise. */
  holes: Vec2[][];
  /** Ids of the curves bounding the region (outer and holes). */
  sources: string[];
  /** Area of the outer loop minus the holes. */
  area: number;
  /** For each loop (outer, then holes): the circle it is exactly, if any. */
  circles: ({ c: Vec2; r: number } | null)[];
}

interface Seg { a: Vec2; b: Vec2; src: string }

export function signedArea(pts: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function pointInLoop(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInRegion(p: Vec2, r: { outer: Vec2[]; holes: Vec2[][] }): boolean {
  return pointInLoop(p, r.outer) && !r.holes.some((h) => pointInLoop(p, h));
}

function segmentsOf(inputs: RegionInput[]): Seg[] {
  const out: Seg[] = [];
  for (const { id, shape } of inputs) {
    let pts: Vec2[];
    if (shape.type === 'line') pts = [shape.a, shape.b];
    else if (shape.type === 'polyline') pts = shape.closed ? [...shape.pts, shape.pts[0]] : shape.pts;
    else if (shape.type === 'circle' || shape.type === 'arc' || shape.type === 'spline') pts = sampleShape(shape);
    else continue;
    for (let i = 1; i < pts.length; i++) out.push({ a: pts[i - 1], b: pts[i], src: id });
  }
  return out;
}

/** Find all regions formed by the given curves (all in one plane's 2D coordinates). */
export function findRegions(inputs: RegionInput[]): Region[] {
  const segs = segmentsOf(inputs);
  if (segs.length < 2) return [];
  // Tolerance relative to the drawing size.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of segs) for (const p of [s.a, s.b]) {
    minX = Math.min(minX, p[0]); minY = Math.min(minY, p[1]);
    maxX = Math.max(maxX, p[0]); maxY = Math.max(maxY, p[1]);
  }
  const size = Math.max(maxX - minX, maxY - minY, 1e-3);
  const eps = Math.max(size * 1e-7, 1e-6);

  // 1. Split segments at crossings and T-junctions.
  const cuts: number[][] = segs.map(() => [0, 1]);
  const bb = segs.map((s) => [Math.min(s.a[0], s.b[0]) - eps, Math.min(s.a[1], s.b[1]) - eps, Math.max(s.a[0], s.b[0]) + eps, Math.max(s.a[1], s.b[1]) + eps]);
  for (let i = 0; i < segs.length; i++) {
    const A = segs[i];
    for (let j = i + 1; j < segs.length; j++) {
      if (bb[i][0] > bb[j][2] || bb[j][0] > bb[i][2] || bb[i][1] > bb[j][3] || bb[j][1] > bb[i][3]) continue;
      const B = segs[j];
      const r = [A.b[0] - A.a[0], A.b[1] - A.a[1]];
      const s = [B.b[0] - B.a[0], B.b[1] - B.a[1]];
      const den = r[0] * s[1] - r[1] * s[0];
      const qp = [B.a[0] - A.a[0], B.a[1] - A.a[1]];
      const lr = Math.hypot(r[0], r[1]), ls = Math.hypot(s[0], s[1]);
      if (lr < eps || ls < eps) continue;
      if (Math.abs(den) > 1e-12 * lr * ls) {
        const t = (qp[0] * s[1] - qp[1] * s[0]) / den;
        const u = (qp[0] * r[1] - qp[1] * r[0]) / den;
        const et = eps / lr, eu = eps / ls;
        if (t >= -et && t <= 1 + et && u >= -eu && u <= 1 + eu) {
          cuts[i].push(Math.max(0, Math.min(1, t)));
          cuts[j].push(Math.max(0, Math.min(1, u)));
        }
      } else {
        // Parallel: if collinear, each segment's ends split the other.
        const cross = Math.abs(qp[0] * r[1] - qp[1] * r[0]) / lr;
        if (cross > eps) continue;
        const proj = (p: Vec2, o: Vec2, d: number[], l2: number) => ((p[0] - o[0]) * d[0] + (p[1] - o[1]) * d[1]) / l2;
        for (const p of [B.a, B.b]) { const t = proj(p, A.a, r, lr * lr); if (t > 0 && t < 1) cuts[i].push(t); }
        for (const p of [A.a, A.b]) { const t = proj(p, B.a, s, ls * ls); if (t > 0 && t < 1) cuts[j].push(t); }
      }
    }
  }

  // 2. Weld vertices and build unique edges.
  const verts: Vec2[] = [];
  const grid = new Map<string, number[]>();
  const cell = eps * 8;
  const vid = (p: Vec2): number => {
    const gx = Math.floor(p[0] / cell), gy = Math.floor(p[1] / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const k of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
        if (Math.hypot(verts[k][0] - p[0], verts[k][1] - p[1]) <= eps * 4) return k;
      }
    }
    verts.push(p);
    const key = `${gx},${gy}`;
    const list = grid.get(key);
    if (list) list.push(verts.length - 1); else grid.set(key, [verts.length - 1]);
    return verts.length - 1;
  };
  const edges = new Map<string, { u: number; v: number; srcs: Set<string> }>();
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const ts = [...new Set(cuts[i])].sort((a, b) => a - b);
    let prev = vid(s.a);
    for (let k = 1; k < ts.length; k++) {
      const t = ts[k];
      const p: Vec2 = t >= 1 ? s.b : [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t];
      const cur = vid(p);
      if (cur !== prev) {
        const key = prev < cur ? `${prev},${cur}` : `${cur},${prev}`;
        const e = edges.get(key);
        if (e) e.srcs.add(s.src); else edges.set(key, { u: Math.min(prev, cur), v: Math.max(prev, cur), srcs: new Set([s.src]) });
      }
      prev = cur;
    }
  }

  // 3. Drop dangling edges (they bound nothing).
  const adj = new Map<number, Set<string>>();
  const link = (v: number, k: string) => { let s = adj.get(v); if (!s) adj.set(v, (s = new Set())); s.add(k); };
  for (const [k, e] of edges) { link(e.u, k); link(e.v, k); }
  const stack = [...adj.keys()].filter((v) => adj.get(v)!.size === 1);
  while (stack.length) {
    const v = stack.pop()!;
    const set = adj.get(v);
    if (!set || set.size !== 1) continue;
    const k = [...set][0];
    const e = edges.get(k)!;
    edges.delete(k);
    set.delete(k);
    const o = e.u === v ? e.v : e.u;
    const os = adj.get(o)!;
    os.delete(k);
    if (os.size === 1) stack.push(o);
  }
  if (!edges.size) return [];

  // 4. Half-edges sorted by angle around each vertex; trace faces (face on the left).
  type Half = { from: number; to: number; edge: string; used: boolean };
  const out = new Map<number, Half[]>();
  for (const [k, e] of edges) {
    for (const [a, b] of [[e.u, e.v], [e.v, e.u]]) {
      let l = out.get(a);
      if (!l) out.set(a, (l = []));
      l.push({ from: a, to: b, edge: k, used: false });
    }
  }
  const ang = (h: Half) => Math.atan2(verts[h.to][1] - verts[h.from][1], verts[h.to][0] - verts[h.from][0]);
  for (const l of out.values()) l.sort((p, q) => ang(p) - ang(q));
  const cycles: { vs: number[]; edges: string[]; area: number }[] = [];
  for (const list of out.values()) {
    for (const start of list) {
      if (start.used) continue;
      const vs: number[] = [];
      const es: string[] = [];
      let h = start;
      let guard = 0;
      while (!h.used && guard++ < 100000) {
        h.used = true;
        vs.push(h.from);
        es.push(h.edge);
        const around = out.get(h.to)!;
        const back = around.findIndex((x) => x.to === h.from && x.edge === h.edge);
        // Next edge clockwise from the way back.
        h = around[(back - 1 + around.length) % around.length];
      }
      const pts = vs.map((v) => verts[v]);
      cycles.push({ vs, edges: es, area: signedArea(pts) });
    }
  }

  // 5. Components, for nesting holes.
  const parent = new Map<number, number>();
  const find = (v: number): number => { let r = v; while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!; return r; };
  for (const e of edges.values()) {
    const a = find(e.u), b = find(e.v);
    if (!parent.has(a)) parent.set(a, a);
    if (a !== b) parent.set(b, a);
  }
  const minArea = eps * eps * 10;
  const faces = cycles.filter((c) => c.area > minArea);
  const outers = cycles.filter((c) => c.area < -minArea);
  const regions: (Region & { comp: number })[] = faces.map((f) => ({
    outer: f.vs.map((v) => verts[v]),
    holes: [],
    sources: [...new Set(f.edges.flatMap((k) => [...edges.get(k)!.srcs]))],
    area: f.area,
    circles: [],
    comp: find(f.vs[0]),
  } as Region & { comp: number }));
  for (const o of outers) {
    const comp = find(o.vs[0]);
    const p = verts[o.vs[0]];
    let best: (typeof regions)[number] | null = null;
    for (const r of regions) {
      if (r.comp === comp) continue;
      if (Math.abs(signedArea(r.outer)) <= Math.abs(o.area)) continue;
      if (!pointInLoop(p, r.outer)) continue;
      if (!best || signedArea(r.outer) < signedArea(best.outer)) best = r;
    }
    if (best) {
      best.holes.push(o.vs.map((v) => verts[v]));
      best.area += o.area; // o.area is negative
      for (const k of o.edges) for (const s of edges.get(k)!.srcs) if (!best.sources.includes(s)) best.sources.push(s);
    }
  }
  // Exact circles, so snapping and DXF keep them round.
  const shapes = new Map(inputs.map((i) => [i.id, i.shape]));
  const circleOf = (loop: Vec2[], ids: string[]) => {
    if (ids.length !== 1) return null;
    const s = shapes.get(ids[0]);
    if (!s || s.type !== 'circle') return null;
    return loop.every((p) => Math.abs(Math.hypot(p[0] - s.c[0], p[1] - s.c[1]) - s.r) < Math.max(eps * 100, s.r * 1e-6)) ? { c: s.c, r: s.r } : null;
  };
  const loopIds = (loop: Vec2[]) => {
    const ids = new Set<string>();
    for (let i = 0; i < loop.length; i++) {
      const a = vid(loop[i]), b = vid(loop[(i + 1) % loop.length]);
      const e = edges.get(a < b ? `${a},${b}` : `${b},${a}`);
      if (e) for (const s of e.srcs) ids.add(s);
    }
    return [...ids];
  };
  return regions.map(({ outer, holes, sources, area }) => ({
    outer, holes, sources, area,
    circles: [outer, ...holes].map((l) => circleOf(l, loopIds(l))),
  }));
}

/** The smallest region containing p. */
export function regionAt<R extends { outer: Vec2[]; holes: Vec2[][]; area: number }>(regions: R[], p: Vec2): R | null {
  let best: R | null = null;
  for (const r of regions) if (pointInRegion(p, r) && (!best || r.area < best.area)) best = r;
  return best;
}

/** A point well inside the region (not on an edge), for use as a seed. */
export function interiorPoint(r: { outer: Vec2[]; holes: Vec2[][] }): Vec2 {
  // Scan a few horizontal lines; take the midpoint of the widest inside span.
  let minY = Infinity, maxY = -Infinity;
  for (const p of r.outer) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
  let best: Vec2 = r.outer[0];
  let bw = -1;
  const loops = [r.outer, ...r.holes];
  for (let k = 1; k < 16; k++) {
    const y = minY + ((maxY - minY) * k) / 16 + (maxY - minY) * 1e-4;
    const xs: number[] = [];
    for (const l of loops) for (let i = 0; i < l.length; i++) {
      const a = l[i], b = l[(i + 1) % l.length];
      if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] > bw) { bw = xs[i + 1] - xs[i]; best = [(xs[i] + xs[i + 1]) / 2, y]; }
    }
  }
  return best;
}
