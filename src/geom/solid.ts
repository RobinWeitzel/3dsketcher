// Solid evaluation: turn extrusion features into one triangle mesh.
//
// With the manifold-3d boolean kernel (WebAssembly, loaded lazily) adds are
// joined and cuts subtracted in creation order. Without it (still loading, or
// it failed) every add/surface feature is meshed on its own and cuts are
// skipped. Analysis of the mesh then gives faces (for picking and snapping
// the work plane), crease edges, smooth edges for silhouettes, and sections.

import * as THREE from 'three';
import { Vec2, Vec3, add3, sub3, scale3, dot3, cross3, norm3, len3 } from './vec';
import { Frame, frameNormal, to3D, frameFromNormal, planeDistance, to2D } from './frame';
import { featureRange } from './features';
import { signedArea } from './regions';
import type { Face } from './faces';
import type { ExtrusionEntity } from '../model/types';

/** Indexed triangle mesh; each triangle remembers its feature. */
export interface SolidMesh {
  pos: number[];
  tris: number[];
  /** Per triangle: index into `owners`. */
  owner: number[];
  owners: string[];
  /** Per owner: false for open surfaces (no inside/outside). */
  closed: boolean[];
}

export const emptyMesh = (): SolidMesh => ({ pos: [], tris: [], owner: [], owners: [], closed: [] });

// ── The boolean kernel ─────────────────────────────────────

/** Minimal slice of the manifold-3d API we use. */
export interface ManifoldKernel {
  CrossSection: new (polys: Vec2[][], fillRule?: 'EvenOdd' | 'NonZero' | 'Positive' | 'Negative') => {
    extrude(h: number): ManifoldObj;
    delete(): void;
  };
  Manifold: { union(a: ManifoldObj, b: ManifoldObj): ManifoldObj };
}
interface ManifoldObj {
  translate(v: Vec3): ManifoldObj;
  transform(m: number[]): ManifoldObj;
  asOriginal(): ManifoldObj;
  originalID(): number;
  add(o: ManifoldObj): ManifoldObj;
  subtract(o: ManifoldObj): ManifoldObj;
  isEmpty(): boolean;
  getMesh(): { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array; runIndex: Uint32Array; runOriginalID: Uint32Array };
  delete(): void;
}

// ── Prisms (fallback, previews, surfaces) ──────────────────

function orient(loop: Vec2[], ccw: boolean): Vec2[] {
  const a = signedArea(loop);
  return (a > 0) === ccw ? loop : [...loop].reverse();
}

function cleanLoop(loop: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of loop) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-9) out.push(p);
  }
  if (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 1e-9) out.pop();
  return out;
}

/** Profile loops ready for meshing: outer CCW, holes CW. */
export function featureLoops(f: ExtrusionEntity): Vec2[][] {
  const loops = f.loops.map((l) => cleanLoop(l.pts)).filter((l) => l.length >= (f.closed ? 3 : 2));
  if (!f.closed) return loops.slice(0, 1);
  return loops.map((l, i) => orient(l, i === 0));
}

/** Mesh of one feature extruded over [z0, z1], appended to `m`. */
export function appendPrism(m: SolidMesh, f: ExtrusionEntity, z0: number, z1: number) {
  const loops = featureLoops(f);
  if (!loops.length || z1 - z0 < 1e-9) return;
  const oi = m.owners.length;
  m.owners.push(f.id);
  m.closed.push(f.closed);
  const n = frameNormal(f.plane);
  const at = (p: Vec2, z: number) => add3(to3D(f.plane, p), scale3(n, z));
  const start = m.pos.length / 3;
  const flat = loops.flat();
  for (const p of flat) m.pos.push(...at(p, z0));
  for (const p of flat) m.pos.push(...at(p, z1));
  const N = flat.length;
  const tri = (a: number, b: number, c: number) => { m.tris.push(start + a, start + b, start + c); m.owner.push(oi); };
  let off = 0;
  for (const l of loops) {
    const cnt = f.closed ? l.length : l.length - 1;
    for (let i = 0; i < cnt; i++) {
      const a = off + i, b = off + ((i + 1) % l.length);
      tri(a, b, N + b);
      tri(a, N + b, N + a);
    }
    off += l.length;
  }
  if (f.closed) {
    const faces = THREE.ShapeUtils.triangulateShape(
      loops[0].map((p) => new THREE.Vector2(p[0], p[1])),
      loops.slice(1).map((h) => h.map((p) => new THREE.Vector2(p[0], p[1]))),
    );
    for (const [a, b, c] of faces) {
      const ccw = (flat[b][0] - flat[a][0]) * (flat[c][1] - flat[a][1]) - (flat[b][1] - flat[a][1]) * (flat[c][0] - flat[a][0]) > 0;
      if (ccw) { tri(N + a, N + b, N + c); tri(a, c, b); }
      else { tri(N + a, N + c, N + b); tri(a, b, c); }
    }
  }
}

// ── Evaluation ─────────────────────────────────────────────

export interface EvalResult { mesh: SolidMesh; failed: string[] }

/** Typical length used for "through all": a generous multiple of the model size. */
export function throughAllLength(features: ExtrusionEntity[]): number {
  let min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (const f of features) {
    const [z0, z1] = f.extent.type === 'throughAll' ? [0, 0] : featureRange(f, 0);
    for (const l of f.loops) for (const p of l.pts) for (const z of [z0, z1]) {
      const q = add3(to3D(f.plane, p), scale3(frameNormal(f.plane), z));
      for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], q[k]); max[k] = Math.max(max[k], q[k]); }
      any = true;
    }
  }
  if (!any) return 1000;
  return Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) * 2 + 100;
}

function cutRange(f: ExtrusionEntity, far: number): [number, number] {
  let [z0, z1] = featureRange(f, far);
  // A cut that starts on its sketch plane (usually a face) overshoots a little,
  // so it opens cleanly instead of leaving a paper-thin skin.
  const eps = 1e-3 * Math.max(1, z1 - z0);
  if (Math.abs(z0) < 1e-9) z0 -= eps;
  if (Math.abs(z1) < 1e-9) z1 += eps;
  return [z0, z1];
}

function frameMatrix(f: Frame): number[] {
  const n = frameNormal(f);
  return [f.x[0], f.x[1], f.x[2], 0, f.y[0], f.y[1], f.y[2], 0, n[0], n[1], n[2], 0, f.origin[0], f.origin[1], f.origin[2], 1];
}

/**
 * Evaluate features (in creation order) into one mesh. Surfaces are always
 * meshed on their own. Features the kernel rejects fall back to their own
 * prism and are reported in `failed`.
 */
export function evaluate(features: ExtrusionEntity[], kernel: ManifoldKernel | null, far = throughAllLength(features)): EvalResult {
  const mesh = emptyMesh();
  const failed: string[] = [];
  const solids = features.filter((f) => f.closed && f.op !== 'surface');
  for (const f of features) if (!f.closed || f.op === 'surface') appendPrism(mesh, f, ...featureRange(f, far));
  if (!kernel) {
    for (const f of solids) if (f.op === 'add') appendPrism(mesh, f, ...featureRange(f, far));
    return { mesh, failed };
  }
  const ids = new Map<number, string>();
  let solid: ManifoldObj | null = null;
  for (const f of solids) {
    let part: ManifoldObj | null = null;
    try {
      const loops = featureLoops(f);
      if (!loops.length) continue;
      const [z0, z1] = f.op === 'cut' ? cutRange(f, far) : featureRange(f, far);
      if (z1 - z0 < 1e-9) continue;
      const cs = new kernel.CrossSection(loops, 'EvenOdd');
      const ex = cs.extrude(z1 - z0);
      cs.delete();
      const moved = ex.translate([0, 0, z0]);
      ex.delete();
      const placed = moved.transform(frameMatrix(f.plane));
      moved.delete();
      part = placed.asOriginal();
      placed.delete();
      ids.set(part.originalID(), f.id);
      if (f.op === 'add') {
        const next: ManifoldObj = solid ? solid.add(part) : part;
        if (solid && next !== solid) solid.delete();
        if (next !== part) part.delete();
        solid = next;
      } else if (solid) {
        const next: ManifoldObj = solid.subtract(part);
        solid.delete();
        part.delete();
        solid = next;
      } else {
        part.delete();
      }
      part = null;
    } catch {
      failed.push(f.id);
      if (part) { try { part.delete(); } catch { /* already freed */ } }
      if (f.op === 'add') appendPrism(mesh, f, ...featureRange(f, far));
    }
  }
  if (solid) {
    try {
      const g = solid.getMesh();
      const base = mesh.pos.length / 3;
      for (let i = 0; i < g.vertProperties.length; i += g.numProp) mesh.pos.push(g.vertProperties[i], g.vertProperties[i + 1], g.vertProperties[i + 2]);
      const ownerIdx = new Map<string, number>();
      for (let r = 0; r < g.runOriginalID.length; r++) {
        const fid = ids.get(g.runOriginalID[r]) ?? '';
        let oi = ownerIdx.get(fid);
        if (oi === undefined) { oi = mesh.owners.length; mesh.owners.push(fid); mesh.closed.push(true); ownerIdx.set(fid, oi); }
        for (let t = g.runIndex[r]; t < g.runIndex[r + 1]; t += 3) {
          mesh.tris.push(base + g.triVerts[t], base + g.triVerts[t + 1], base + g.triVerts[t + 2]);
          mesh.owner.push(oi);
        }
      }
    } finally {
      solid.delete();
    }
  }
  return { mesh, failed };
}

// ── Analysis ───────────────────────────────────────────────

export interface SmoothEdge { a: Vec3; b: Vec3; n1: Vec3; n2: Vec3 }

export interface MeshAnalysis {
  faces: Face[];
  /** Sharp edges and open boundaries, always drawn. */
  creases: [Vec3, Vec3][];
  /** Edges inside curved faces; drawn where they form the outline (silhouette). */
  smooth: SmoothEdge[];
}

const CREASE_COS = Math.cos((20 * Math.PI) / 180);
const PLANAR_COS = Math.cos((0.05 * Math.PI) / 180);

const P = (m: SolidMesh, i: number): Vec3 => [m.pos[i * 3], m.pos[i * 3 + 1], m.pos[i * 3 + 2]];

export function analyze(m: SolidMesh): MeshAnalysis {
  const nt = m.tris.length / 3;
  const normals: Vec3[] = [];
  const valid: boolean[] = [];
  for (let t = 0; t < nt; t++) {
    const a = P(m, m.tris[t * 3]), b = P(m, m.tris[t * 3 + 1]), c = P(m, m.tris[t * 3 + 2]);
    const cr = cross3(sub3(b, a), sub3(c, a));
    const l = len3(cr);
    valid.push(l > 1e-12);
    normals.push(l > 1e-12 ? scale3(cr, 1 / l) : [0, 0, 1]);
  }
  // Edge → triangles.
  const edgeTris = new Map<string, number[]>();
  for (let t = 0; t < nt; t++) {
    if (!valid[t]) continue;
    for (let k = 0; k < 3; k++) {
      const u = m.tris[t * 3 + k], v = m.tris[t * 3 + ((k + 1) % 3)];
      const key = u < v ? `${u},${v}` : `${v},${u}`;
      const l = edgeTris.get(key);
      if (l) l.push(t); else edgeTris.set(key, [t]);
    }
  }
  // Union-find: planar groups, then curved groups (joined across smooth edges).
  const mk = () => { const p = Array.from({ length: nt }, (_, i) => i); const f = (x: number): number => { while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; } return x; }; return { f, u: (a: number, b: number) => { p[f(a)] = f(b); } }; };
  const planar = mk(), curved = mk();
  const creases: [Vec3, Vec3][] = [];
  const smooth: SmoothEdge[] = [];
  for (const [key, ts] of edgeTris) {
    const [u, v] = key.split(',').map(Number);
    if (ts.length !== 2 || m.owner[ts[0]] !== m.owner[ts[1]] && !(m.closed[m.owner[ts[0]]] && m.closed[m.owner[ts[1]]])) {
      creases.push([P(m, u), P(m, v)]);
      continue;
    }
    const [t1, t2] = ts;
    const d = dot3(normals[t1], normals[t2]);
    if (d >= PLANAR_COS) { planar.u(t1, t2); curved.u(t1, t2); }
    else if (d >= CREASE_COS) { curved.u(t1, t2); smooth.push({ a: P(m, u), b: P(m, v), n1: normals[t1], n2: normals[t2] }); }
    else creases.push([P(m, u), P(m, v)]);
  }
  // Build faces.
  const groups = new Map<number, number[]>();
  for (let t = 0; t < nt; t++) {
    if (!valid[t]) continue;
    const r = curved.f(t);
    const g = groups.get(r);
    if (g) g.push(t); else groups.set(r, [t]);
  }
  const faces: Face[] = [];
  for (const ts of groups.values()) {
    const isCurved = ts.some((t) => planar.f(t) !== planar.f(ts[0]));
    const owners = [...new Set(ts.map((t) => m.owners[m.owner[t]]))];
    const closed = ts.every((t) => m.closed[m.owner[t]]);
    const tris: Vec3[] = [];
    for (const t of ts) tris.push(P(m, m.tris[t * 3]), P(m, m.tris[t * 3 + 1]), P(m, m.tris[t * 3 + 2]));
    const loops = boundaryLoops(m, ts);
    if (!isCurved) {
      const n = normals[ts[0]];
      const fr = frameFromNormal(P(m, m.tris[ts[0] * 3]), n);
      const area = (l: Vec3[]) => signedArea(l.map((p) => to2D(fr, p)));
      loops.sort((p, q) => Math.abs(area(q)) - Math.abs(area(p)));
      const [outer, ...holes] = loops.map((l) => simplify(l));
      if (!outer || outer.length < 3) continue;
      faces.push({ entityId: owners[0], owners, kind: 'side', outline: outer, holes, tris, normal: n, outward: closed });
    } else {
      let avg: Vec3 = [0, 0, 0];
      for (const t of ts) avg = add3(avg, normals[t]);
      const n = len3(avg) > 1e-9 ? norm3(avg) : normals[ts[0]];
      const cyl = fitCylinder(ts.map((t) => normals[t]), ts.map((t) => centroid(m, t)), tris);
      const longest = loops.reduce((p, q) => (q.length > p.length ? q : p), loops[0] ?? []);
      faces.push({ entityId: owners[0], owners, kind: 'curved', outline: longest, tris, normal: n, outward: closed, ...(cyl ? { axis: cyl.axis, base: cyl.base } : {}) });
    }
  }
  return { faces, creases, smooth };
}

function centroid(m: SolidMesh, t: number): Vec3 {
  const a = P(m, m.tris[t * 3]), b = P(m, m.tris[t * 3 + 1]), c = P(m, m.tris[t * 3 + 2]);
  return scale3(add3(add3(a, b), c), 1 / 3);
}

/** Boundary loops of a set of triangles, oriented like the triangles. */
function boundaryLoops(m: SolidMesh, ts: number[]): Vec3[][] {
  const count = new Map<string, number>();
  const key = (u: number, v: number) => (u < v ? `${u},${v}` : `${v},${u}`);
  for (const t of ts) for (let k = 0; k < 3; k++) {
    const k2 = key(m.tris[t * 3 + k], m.tris[t * 3 + ((k + 1) % 3)]);
    count.set(k2, (count.get(k2) ?? 0) + 1);
  }
  const next = new Map<number, number[]>();
  for (const t of ts) for (let k = 0; k < 3; k++) {
    const u = m.tris[t * 3 + k], v = m.tris[t * 3 + ((k + 1) % 3)];
    if (count.get(key(u, v)) !== 1) continue;
    const l = next.get(u);
    if (l) l.push(v); else next.set(u, [v]);
  }
  const loops: Vec3[][] = [];
  for (const startV of [...next.keys()]) {
    while ((next.get(startV)?.length ?? 0) > 0) {
      const loop: Vec3[] = [];
      let v = startV;
      let guard = 0;
      do {
        loop.push(P(m, v));
        const l = next.get(v);
        if (!l || !l.length) break;
        v = l.pop()!;
      } while (v !== startV && guard++ < 100000);
      if (loop.length >= 3) loops.push(loop);
    }
  }
  return loops;
}

/** Drop vertices where the outline runs straight on. */
function simplify(loop: Vec3[]): Vec3[] {
  if (loop.length <= 3) return loop;
  const out: Vec3[] = [];
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const a = loop[(i - 1 + n) % n], b = loop[i], c = loop[(i + 1) % n];
    const u = sub3(b, a), v = sub3(c, b);
    const lu = len3(u), lv = len3(v);
    if (lu < 1e-9) continue;
    if (lv > 1e-9 && dot3(u, v) / (lu * lv) > 1 - 1e-9) continue;
    out.push(b);
  }
  return out.length >= 3 ? out : loop;
}

/** If all facet normals are perpendicular to one direction, the face is (part of) a cylinder. */
function fitCylinder(normals: Vec3[], centres: Vec3[], pts: Vec3[]): { axis: { p: Vec3; d: Vec3 }; base: Frame } | null {
  if (normals.length < 2) return null;
  // The facet most perpendicular to the first gives the best-conditioned axis.
  const i0 = 0;
  let i1 = 1, best = 2;
  for (let i = 1; i < normals.length; i++) {
    const d = Math.abs(dot3(normals[0], normals[i]));
    if (d < best) { best = d; i1 = i; }
  }
  const dRaw = cross3(normals[i0], normals[i1]);
  if (len3(dRaw) < 1e-6) return null;
  const d = norm3(dRaw);
  if (normals.some((n) => Math.abs(dot3(n, d)) > 0.02)) return null;
  // Axis: the point nearest to all facets' normal lines (least squares, in the plane across the axis).
  const f = frameFromNormal(centres[i0], d);
  let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < normals.length; i++) {
    const p = to2D(f, centres[i]);
    const nn = to2D(f, add3(f.origin, normals[i]));
    const l = Math.hypot(nn[0], nn[1]) || 1;
    const nx = nn[0] / l, ny = nn[1] / l;
    const m11 = 1 - nx * nx, m12 = -nx * ny, m22 = 1 - ny * ny;
    a11 += m11; a12 += m12; a22 += m22;
    b1 += m11 * p[0] + m12 * p[1]; b2 += m12 * p[0] + m22 * p[1];
  }
  const det = a11 * a22 - a12 * a12;
  if (Math.abs(det) < 1e-12) return null;
  const c2: Vec2 = [(b1 * a22 - b2 * a12) / det, (a11 * b2 - a12 * b1) / det];
  let c = to3D(f, c2);
  // Put the axis point at the low end of the face.
  let lo = Infinity;
  for (const q of pts) lo = Math.min(lo, dot3(sub3(q, c), d));
  c = add3(c, scale3(d, lo));
  return { axis: { p: c, d }, base: frameFromNormal(c, d) };
}

/** Smooth edges currently on the outline, seen from `eye` (perspective) or along `dir` (orthographic). */
export function silhouettes(smooth: SmoothEdge[], view: { eye?: Vec3; dir?: Vec3 }): [Vec3, Vec3][] {
  const out: [Vec3, Vec3][] = [];
  for (const e of smooth) {
    const v = view.dir ? scale3(view.dir, -1) : sub3(view.eye!, e.a);
    if (dot3(e.n1, v) * dot3(e.n2, v) <= 0) out.push([e.a, e.b]);
  }
  return out;
}

/** Cut the mesh with a plane: closed and open outlines in the plane's 2D coordinates. */
export function slice(m: SolidMesh, f: Frame): Vec2[][] {
  const segs: [Vec2, Vec2][] = [];
  const nt = m.tris.length / 3;
  for (let t = 0; t < nt; t++) {
    const v = [0, 1, 2].map((k) => P(m, m.tris[t * 3 + k]));
    const d = v.map((p) => planeDistance(f, p));
    const pts: Vec2[] = [];
    for (let k = 0; k < 3; k++) {
      const a = k, b = (k + 1) % 3;
      if ((d[a] > 0) !== (d[b] > 0)) {
        const s = d[a] / (d[a] - d[b]);
        pts.push(to2D(f, add3(v[a], scale3(sub3(v[b], v[a]), s))));
      }
    }
    if (pts.length === 2 && Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]) > 1e-9) segs.push([pts[0], pts[1]]);
  }
  // Chain segments into polylines.
  const k = (p: Vec2) => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)}`;
  const byEnd = new Map<string, number[]>();
  segs.forEach((s, i) => { for (const p of s) { const l = byEnd.get(k(p)); if (l) l.push(i); else byEnd.set(k(p), [i]); } });
  const used = new Set<number>();
  const out: Vec2[][] = [];
  for (let i = 0; i < segs.length; i++) {
    if (used.has(i)) continue;
    used.add(i);
    const line: Vec2[] = [segs[i][0], segs[i][1]];
    for (const dir of [1, -1]) {
      for (;;) {
        const end = dir === 1 ? line[line.length - 1] : line[0];
        const j = (byEnd.get(k(end)) ?? []).find((x) => !used.has(x));
        if (j === undefined) break;
        used.add(j);
        const s = segs[j];
        const nxt = k(s[0]) === k(end) ? s[1] : s[0];
        if (dir === 1) line.push(nxt); else line.unshift(nxt);
      }
    }
    out.push(line);
  }
  // Merge collinear points.
  return out.map((l) => l.filter((p, i) => {
    if (i === 0 || i === l.length - 1) return true;
    const a = l[i - 1], c = l[i + 1];
    return Math.abs((p[0] - a[0]) * (c[1] - a[1]) - (p[1] - a[1]) * (c[0] - a[0])) > 1e-9 * Math.max(1, Math.hypot(c[0] - a[0], c[1] - a[1]));
  }));
}

/** ASCII STL of the mesh; `map` converts to output coordinates. */
export function toStl(m: SolidMesh, map: (p: Vec3) => Vec3 = (p) => p): string {
  const lines = ['solid sketch'];
  const nt = m.tris.length / 3;
  const f = (v: number) => v.toFixed(5);
  for (let t = 0; t < nt; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => map(P(m, m.tris[t * 3 + k])));
    const n = cross3(sub3(b, a), sub3(c, a));
    const l = len3(n) || 1;
    lines.push(`facet normal ${f(n[0] / l)} ${f(n[1] / l)} ${f(n[2] / l)}`, 'outer loop');
    for (const p of [a, b, c]) lines.push(`vertex ${f(p[0])} ${f(p[1])} ${f(p[2])}`);
    lines.push('endloop', 'endfacet');
  }
  lines.push('endsolid sketch');
  return lines.join('\n');
}

/** Extent of the mesh along a direction. */
export function extentAlong(m: SolidMesh, d: Vec3): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < m.pos.length; i += 3) {
    const s = m.pos[i] * d[0] + m.pos[i + 1] * d[1] + m.pos[i + 2] * d[2];
    lo = Math.min(lo, s); hi = Math.max(hi, s);
  }
  return [lo, hi];
}
