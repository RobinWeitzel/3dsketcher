// Minimal DXF (R12 / AC1009) writer. Pure functions, so they are unit-testable.
//
// World is Y-up; CAD is Z-up. We map (x, y, z) → (x, -z, y): the "Top" plane
// becomes the XY plane in CAD, and the mapping is a proper rotation.

import { Vec2, Vec3, cross3, dot3, norm3, add2, fromAngle } from '../geom/vec';
import { Frame, frameNormal, to3D } from '../geom/frame';
import { sampleShape, arcSweep } from '../geom/curves';
import { dimGraphics } from '../geom/dims';
import { expand } from '../geom/entities';
import { toPlane } from '../snap/snap';
import type { Entity, Layer } from '../model/types';
import { coplanar } from '../geom/frame';
import { slice, type SolidMesh } from '../geom/solid';

export const toCad = (p: Vec3): Vec3 => [p[0], -p[2], p[1]];

/** AutoCAD "arbitrary axis algorithm": OCS axes for an extrusion direction. */
export function ocsAxes(n: Vec3): { ax: Vec3; ay: Vec3 } {
  const lim = 1 / 64;
  const ax = norm3(Math.abs(n[0]) < lim && Math.abs(n[1]) < lim ? cross3([0, 1, 0], n) : cross3([0, 0, 1], n));
  const ay = norm3(cross3(n, ax));
  return { ax, ay };
}

class Writer {
  private out: string[] = [];
  pair(code: number, value: string | number) {
    this.out.push(String(code), typeof value === 'number' ? fmt(value) : value);
  }
  text() { return this.out.join('\n') + '\n'; }
}

function fmt(v: number): string {
  if (!Number.isFinite(v)) return '0';
  const s = v.toFixed(9);
  return s.includes('.') ? s.replace(/\.?0+$/, '') || '0' : s;
}

export function layerName(name: string): string {
  const s = name.replace(/[<>/\\":;?*|=,`]/g, '_').trim();
  return s || 'Layer';
}

interface Emit {
  line(layer: string, a: Vec3, b: Vec3, color?: number): void;
  poly(layer: string, pts: Vec3[], closed: boolean, color?: number): void;
  circle(layer: string, c: Vec3, r: number, n: Vec3, color?: number): void;
  /** Angles in radians, measured in the OCS of n. */
  arc(layer: string, c: Vec3, r: number, n: Vec3, start: number, end: number, color?: number): void;
  text(layer: string, at: Vec3, h: number, n: Vec3, s: string): void;
}

function emitter(w: Writer): Emit {
  const xyz = (base: number, p: Vec3) => { w.pair(base, p[0]); w.pair(base + 10, p[1]); w.pair(base + 20, p[2]); };
  const common = (type: string, layer: string, color?: number) => {
    w.pair(0, type);
    w.pair(8, layer);
    if (color) w.pair(62, color);
  };
  const extr = (n: Vec3) => { if (Math.abs(n[2] - 1) > 1e-9) xyz(210, n); };
  const ocs = (p: Vec3, n: Vec3): Vec3 => {
    const { ax, ay } = ocsAxes(n);
    return [dot3(p, ax), dot3(p, ay), dot3(p, n)];
  };
  return {
    line(layer, a, b, color) { common('LINE', layer, color); xyz(10, a); xyz(11, b); },
    poly(layer, pts, closed, color) {
      common('POLYLINE', layer, color);
      w.pair(66, 1);
      xyz(10, [0, 0, 0]);
      w.pair(70, 8 | (closed ? 1 : 0));
      for (const p of pts) { w.pair(0, 'VERTEX'); w.pair(8, layer); xyz(10, p); w.pair(70, 32); }
      w.pair(0, 'SEQEND');
      w.pair(8, layer);
    },
    circle(layer, c, r, n, color) { common('CIRCLE', layer, color); xyz(10, ocs(c, n)); w.pair(40, r); extr(n); },
    arc(layer, c, r, n, start, end, color) {
      common('ARC', layer, color);
      xyz(10, ocs(c, n));
      w.pair(40, r);
      w.pair(50, (start * 180) / Math.PI);
      w.pair(51, (end * 180) / Math.PI);
      extr(n);
    },
    text(layer, at, h, n, s) { common('TEXT', layer); xyz(10, ocs(at, n)); w.pair(40, h); w.pair(1, s); extr(n); },
  };
}

/** Angle of a frame's x axis inside the OCS of normal n. */
function ocsRotation(f: Frame, n: Vec3, map: (p: Vec3) => Vec3): number {
  const { ax, ay } = ocsAxes(n);
  const x = map(f.x);
  return Math.atan2(dot3(x, ay), dot3(x, ax));
}

function header(w: Writer, layers: string[]) {
  w.pair(999, '3D Sketcher export (units: mm)');
  w.pair(0, 'SECTION'); w.pair(2, 'HEADER');
  w.pair(9, '$ACADVER'); w.pair(1, 'AC1009');
  w.pair(9, '$INSUNITS'); w.pair(70, 4);
  w.pair(0, 'ENDSEC');
  w.pair(0, 'SECTION'); w.pair(2, 'TABLES');
  w.pair(0, 'TABLE'); w.pair(2, 'LAYER'); w.pair(70, layers.length);
  for (const l of layers) {
    w.pair(0, 'LAYER'); w.pair(2, l); w.pair(70, 0); w.pair(62, 7); w.pair(6, 'CONTINUOUS');
  }
  w.pair(0, 'ENDTAB');
  w.pair(0, 'ENDSEC');
  w.pair(0, 'SECTION'); w.pair(2, 'ENTITIES');
}

function footer(w: Writer) {
  w.pair(0, 'ENDSEC');
  w.pair(0, 'EOF');
}

/**
 * Emit one plain (non-extruded) entity. `map` converts world points/directions
 * to output coordinates; `frame` is the frame the entity's 2D data lives in.
 */
function emitEntity(em: Emit, e: Entity, layer: string, map: (p: Vec3) => Vec3) {
  const f = e.plane;
  const P = (p: Vec2) => map(to3D(f, p));
  const n = norm3(map(frameNormal(f)));
  const color = e.style.kind === 'construction' ? 8 : e.style.kind === 'center' ? 1 : undefined;
  switch (e.type) {
    case 'line': em.line(layer, P(e.a), P(e.b), color); return;
    case 'polyline': em.poly(layer, e.pts.map(P), e.closed, color); return;
    case 'circle': em.circle(layer, P(e.c), e.r, n, color); return;
    case 'arc': {
      const rot = ocsRotation(f, n, map);
      const sweep = arcSweep(e.start, e.end);
      em.arc(layer, P(e.c), e.r, n, e.start + rot, e.start + rot + sweep, color);
      return;
    }
    case 'spline': case 'freehand': {
      const pts = sampleShape(e);
      const closed = e.type === 'spline' && e.closed;
      em.poly(layer, (closed ? pts.slice(0, -1) : pts).map(P), closed, color);
      return;
    }
    case 'dimLinear': case 'dimRadial': {
      const g = dimGraphics(e)!;
      for (const pl of g.lines) em.poly(layer, pl.map(P), false);
      const h = 2.5;
      const at = add2(g.label, fromAngle(Math.PI / 2, h * 0.4));
      em.text(layer, P(at), h, n, g.text);
      return;
    }
  }
}

export interface DxfInput {
  entities: Entity[];
  layers: Layer[];
  /** Evaluated solid: its edges (world), and the mesh for sections. */
  solid?: { edges: [Vec3, Vec3][]; mesh: SolidMesh };
  /** Sketch curves used up by extrusions (hidden in the app, left out of the export). */
  consumed?: Set<string>;
}

const skip = (input: DxfInput, e: Entity) => e.type === 'extrusion' || !!input.consumed?.has(e.id);

/** Full 3D model, Z-up, mm. Solids are written as their edges on a 'Solid' layer. */
export function dxf3D(input: DxfInput): string {
  const w = new Writer();
  const names = new Map(input.layers.map((l) => [l.id, layerName(l.name)]));
  const visible = new Set(input.layers.filter((l) => l.visible).map((l) => l.id));
  const solidEdges = input.solid?.edges ?? [];
  const used = [...new Set([...names.values(), 'Dimensions', ...(solidEdges.length ? ['Solid'] : [])])];
  header(w, used);
  const em = emitter(w);
  for (const [a, b] of solidEdges) em.line('Solid', toCad(a), toCad(b));
  for (const e of input.entities) {
    if (!visible.has(e.layerId) || skip(input, e)) continue;
    const layer = e.type === 'dimLinear' || e.type === 'dimRadial' ? 'Dimensions' : names.get(e.layerId) ?? '0';
    for (const part of expand(e)) emitEntity(em, part, layer, toCad);
  }
  footer(w);
  return w.text();
}

/**
 * Flat 2D drawing of everything lying in the given plane, in that plane's
 * (u, v) coordinates — ready to use as a CAD sketch.
 */
export function dxfPlane(input: DxfInput, plane: Frame): { text: string; count: number } {
  const w = new Writer();
  const names = new Map(input.layers.map((l) => [l.id, layerName(l.name)]));
  const visible = new Set(input.layers.filter((l) => l.visible).map((l) => l.id));
  const section = input.solid ? slice(input.solid.mesh, plane) : [];
  header(w, [...new Set([...names.values(), 'Dimensions', ...(section.length ? ['Section'] : [])])]);
  const em = emitter(w);
  // Output frame: the work plane becomes XY.
  const flat: Frame = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] };
  let count = 0;
  // Where the work plane cuts the solid.
  for (const loop of section) {
    const closed = loop.length > 2 && Math.hypot(loop[0][0] - loop[loop.length - 1][0], loop[0][1] - loop[loop.length - 1][1]) < 1e-6;
    em.poly('Section', (closed ? loop.slice(0, -1) : loop).map((p) => [p[0], p[1], 0] as Vec3), closed);
    count++;
  }
  for (const e of input.entities) {
    if (!visible.has(e.layerId) || skip(input, e)) continue;
    const layer = e.type === 'dimLinear' || e.type === 'dimRadial' ? 'Dimensions' : names.get(e.layerId) ?? '0';
    for (const part of expand(e)) {
      if (!coplanar(part.plane, plane)) continue;
      const s = toPlane(part, plane);
      emitEntity(em, { ...part, ...(s as object), plane: flat } as Entity, layer, (p) => p);
      count++;
    }
  }
  footer(w);
  return { text: w.text(), count };
}
