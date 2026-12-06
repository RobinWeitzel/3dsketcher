import { describe, it, expect } from 'vitest';
import { dxf3D, dxfPlane, ocsAxes, toCad } from '../src/io/dxf';
import { presetFrame, frameFromNormal, to3D } from '../src/geom/frame';
import { dot3, norm3, type Vec3 } from '../src/geom/vec';
import { DEFAULT_STYLE, type Entity } from '../src/model/types';
import { featuresFromCurves } from '../src/geom/features';
import { evaluate, analyze } from '../src/geom/solid';

const layers = [{ id: 'l', name: 'Layer 1', visible: true }];
const ent = (e: Partial<Entity> & { type: Entity['type'] }): Entity =>
  ({ id: Math.random().toString(36), layerId: 'l', style: DEFAULT_STYLE, plane: presetFrame('top'), ...e }) as Entity;

/** Parse DXF into a list of entities with group-code maps. */
function parse(text: string) {
  const lines = text.split('\n');
  const out: { type: string; codes: Map<number, string[]> }[] = [];
  let inEnt = false;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i], 10), val = lines[i + 1];
    if (code === 2 && val === 'ENTITIES') { inEnt = true; continue; }
    if (!inEnt) continue;
    if (code === 0) { out.push({ type: val, codes: new Map() }); continue; }
    const cur = out[out.length - 1];
    if (!cur) continue;
    if (!cur.codes.has(code)) cur.codes.set(code, []);
    cur.codes.get(code)!.push(val);
  }
  return out;
}
const num = (e: { codes: Map<number, string[]> }, c: number, d = 0) => parseFloat(e.codes.get(c)?.[0] ?? String(d));

describe('DXF export', () => {
  it('writes a valid skeleton with layers', () => {
    const t = dxf3D({ entities: [], layers });
    expect(t).toContain('AC1009');
    expect(t).toContain('Layer 1');
    expect(t.trim().endsWith('EOF')).toBe(true);
  });

  it('maps the top plane to CAD XY (Z up)', () => {
    const t = dxf3D({ entities: [ent({ type: 'line', a: [0, 0], b: [10, 20] })], layers });
    const [l] = parse(t).filter((e) => e.type === 'LINE');
    // top plane v = -Z (world) → CAD +Y
    expect([num(l, 11), num(l, 21), num(l, 31)]).toEqual([10, 20, 0]);
  });

  it('places arcs on tilted planes correctly (OCS)', () => {
    const f = frameFromNormal([5, 7, 9], norm3([1, 2, 0.5]));
    const arc = ent({ type: 'arc', plane: f, c: [3, 4], r: 10, start: 0.3, end: 1.9 });
    const [a] = parse(dxf3D({ entities: [arc], layers })).filter((e) => e.type === 'ARC');
    const n: Vec3 = [num(a, 210, 0), num(a, 220, 0), num(a, 230, 1)];
    const { ax, ay } = ocsAxes(n);
    const c: Vec3 = [num(a, 10), num(a, 20), num(a, 30)];
    const r = num(a, 40);
    for (const [code, t] of [[50, 0.3], [51, 1.9]] as const) {
      const ang = (num(a, code) * Math.PI) / 180;
      const pt: Vec3 = [0, 1, 2].map((i) => ax[i] * c[0] + ay[i] * c[1] + n[i] * c[2] + r * (Math.cos(ang) * ax[i] + Math.sin(ang) * ay[i])) as Vec3;
      const expected = toCad(to3D(f, [3 + 10 * Math.cos(t), 4 + 10 * Math.sin(t)]));
      for (let i = 0; i < 3; i++) expect(pt[i]).toBeCloseTo(expected[i], 4);
    }
    expect(Math.abs(dot3(n, n) - 1)).toBeLessThan(1e-6);
  });

  it('writes solid edges and leaves out the feature and its used-up profile', () => {
    const rect = ent({ type: 'polyline', pts: [[0, 0], [10, 0], [10, 5], [0, 5]], closed: true });
    const [f] = featuresFromCurves([rect], (plane) => ({ id: 'f', layerId: 'l', style: DEFAULT_STYLE, plane }), { type: 'depth', d: 8 });
    const mesh = evaluate([f], null).mesh;
    const solid = { edges: analyze(mesh).creases, mesh };
    const ents = parse(dxf3D({ entities: [rect, f], layers, solid, consumed: new Set([rect.id]) }));
    expect(ents.filter((e) => e.type === 'POLYLINE').length).toBe(0);
    const lines = ents.filter((e) => e.type === 'LINE');
    expect(lines.length).toBe(12);
    expect(lines.every((l) => l.codes.get(8)?.[0] === 'Solid')).toBe(true);
  });

  it('2D plane export includes the section through the solid', () => {
    const rect = ent({ type: 'polyline', pts: [[0, 0], [10, 0], [10, 5], [0, 5]], closed: true });
    const [f] = featuresFromCurves([rect], (plane) => ({ id: 'f', layerId: 'l', style: DEFAULT_STYLE, plane }), { type: 'depth', d: 8 });
    const mesh = evaluate([f], null).mesh;
    const mid = presetFrame('top', [0, 4, 0]);
    const { text, count } = dxfPlane({ entities: [rect, f], layers, solid: { edges: [], mesh }, consumed: new Set([rect.id]) }, mid);
    expect(count).toBe(1);
    const [p] = parse(text).filter((e) => e.type === 'POLYLINE');
    expect(p.codes.get(8)?.[0]).toBe('Section');
  });

  it('2D plane export keeps only coplanar shapes in plane coordinates', () => {
    const front = presetFrame('front', [0, 0, -30]);
    const onPlane = ent({ type: 'circle', plane: front, c: [5, 6], r: 3 });
    const off = ent({ type: 'line', a: [0, 0], b: [1, 1] });
    const { text, count } = dxfPlane({ entities: [onPlane, off], layers }, front);
    expect(count).toBe(1);
    const [c] = parse(text).filter((e) => e.type === 'CIRCLE');
    expect([num(c, 10), num(c, 20), num(c, 30)]).toEqual([5, 6, 0]);
    expect(c.codes.has(210)).toBe(false);
  });
});
