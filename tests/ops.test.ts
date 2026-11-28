import { describe, it, expect } from 'vitest';
import { trim, fillet } from '../src/geom/ops';
import { expand, mirrorEntity, rotateEntity, translateEntity } from '../src/geom/entities';
import { to3D, presetFrame } from '../src/geom/frame';
import { keyPoints } from '../src/geom/curves';
import { DEFAULT_STYLE, type Entity, type Shape } from '../src/model/types';

const L = (a: [number, number], b: [number, number]): Extract<Shape, { type: 'line' }> => ({ type: 'line', a, b });

describe('trim', () => {
  it('removes the middle of a line between two cutters', () => {
    const r = trim(L([0, 0], [100, 0]), [L([30, -10], [30, 10]), L([60, -10], [60, 10])], [45, 1]);
    expect(r).toEqual([L([0, 0], [30, 0]), L([60, 0], [100, 0])]);
  });
  it('removes a line end', () => {
    const r = trim(L([0, 0], [100, 0]), [L([30, -10], [30, 10])], [10, 0]);
    expect(r).toEqual([L([30, 0], [100, 0])]);
  });
  it('deletes a line without intersections', () => {
    expect(trim(L([0, 0], [100, 0]), [], [10, 0])).toEqual([]);
  });
  it('turns a circle into an arc', () => {
    const r = trim({ type: 'circle', c: [0, 0], r: 10 }, [L([-20, 0], [20, 0])], [0, 10]);
    expect(r?.length).toBe(1);
    const a = r![0];
    expect(a.type).toBe('arc');
    if (a.type !== 'arc') return;
    // Kept the lower half: CCW from π to 2π.
    expect(Math.cos(a.start)).toBeCloseTo(-1);
    expect(Math.cos(a.end)).toBeCloseTo(1);
  });
  it('splits an arc', () => {
    const r = trim({ type: 'arc', c: [0, 0], r: 10, start: 0, end: Math.PI }, [L([0, -20], [0, 20])], [7, 7]);
    expect(r?.length).toBe(1);
    const a = r![0];
    if (a.type !== 'arc') throw new Error();
    expect(a.start).toBeCloseTo(Math.PI / 2);
    expect(a.end).toBeCloseTo(Math.PI);
  });
});

describe('fillet', () => {
  it('rounds a right-angle corner', () => {
    const r = fillet(L([0, 0], [50, 0]), L([0, 0], [0, 50]), 10, [5, 5])!;
    expect(r).not.toBeNull();
    expect(r.l1.b[0]).toBeCloseTo(10);
    expect(r.l2.b[1]).toBeCloseTo(10);
    expect(r.arc.r).toBeCloseTo(10);
    expect(r.arc.c[0]).toBeCloseTo(10);
    expect(r.arc.c[1]).toBeCloseTo(10);
  });
  it('rejects a radius that does not fit', () => {
    expect(fillet(L([0, 0], [5, 0]), L([0, 0], [0, 50]), 10, [1, 1])).toBeNull();
  });
  it('picks the tapped quadrant of crossing lines', () => {
    const r = fillet(L([-50, 0], [50, 0]), L([0, -50], [0, 50]), 5, [-3, -3])!;
    expect(r.l1.a).toEqual([-50, 0]);
    expect(r.l2.a).toEqual([0, -50]);
  });
});

describe('entity transforms', () => {
  const base: Entity = { id: 'x', type: 'line', a: [0, 0], b: [10, 0], plane: presetFrame('top'), layerId: 'l', style: DEFAULT_STYLE };
  it('translates', () => {
    const t = translateEntity(base, [0, 5, 0]);
    if (t.type !== 'line') throw new Error();
    expect(to3D(t.plane, t.b)).toEqual([10, 5, 0]);
  });
  it('rotates about the Y axis', () => {
    const r = rotateEntity(base, [0, 0, 0], [0, 1, 0], Math.PI / 2);
    if (r.type !== 'line') throw new Error();
    const p = to3D(r.plane, r.b);
    expect(p[0]).toBeCloseTo(0); expect(p[2]).toBeCloseTo(-10);
  });
  it('mirrors across a plane', () => {
    const m = mirrorEntity(base, [20, 0, 0], [1, 0, 0]);
    if (m.type !== 'line') throw new Error();
    expect(to3D(m.plane, m.b)[0]).toBeCloseTo(30);
    expect(to3D(m.plane, m.a)[0]).toBeCloseTo(40);
  });
  it('mirrored extrusion stays on the mirrored side', () => {
    const e: Entity = { ...base, extrude: 20 };
    const m = mirrorEntity(e, [0, 10, 0], [0, 1, 0]);
    const parts = expand(m);
    const top = parts[1];
    if (top.type !== 'line') throw new Error();
    expect(to3D(top.plane, top.a)[1]).toBeCloseTo(0);
    const base2 = parts[0];
    if (base2.type !== 'line') throw new Error();
    expect(to3D(base2.plane, base2.a)[1]).toBeCloseTo(20);
  });
  it('expands an extruded rectangle into profile, top and 4 edges', () => {
    const rect: Entity = { ...base, type: 'polyline', pts: [[0, 0], [10, 0], [10, 5], [0, 5]], closed: true, extrude: 7 } as Entity;
    const parts = expand(rect);
    expect(parts.length).toBe(6);
    const edge = parts[2];
    if (edge.type !== 'line') throw new Error();
    expect(to3D(edge.plane, edge.b)).toEqual([0, 7, 0].map((v) => v) as [number, number, number]);
    expect(keyPoints(parts[1]).length).toBeGreaterThan(0);
  });
});
