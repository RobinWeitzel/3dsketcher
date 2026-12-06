import { describe, it, expect, beforeAll } from 'vitest';
import Module from 'manifold-3d';
import { evaluate, analyze, slice, silhouettes, type ManifoldKernel } from '../src/geom/solid';
import { featureFromRegion } from '../src/geom/features';
import { findRegions, regionAt } from '../src/geom/regions';
import { presetFrame, offsetFrame } from '../src/geom/frame';
import { DEFAULT_STYLE, type ExtrusionEntity, type Extent } from '../src/model/types';
import type { Vec2 } from '../src/geom/vec';

let kernel: ManifoldKernel;
beforeAll(async () => {
  const w = await Module();
  w.setup();
  kernel = w as unknown as ManifoldKernel;
});

const top = presetFrame('top'); // normal +Y
let n = 0;
function feature(plane = top, shapes: { type: 'polyline' | 'circle'; [k: string]: unknown }[], seed: Vec2, op: 'add' | 'cut', extent: Extent): ExtrusionEntity {
  const r = regionAt(findRegions(shapes.map((s, i) => ({ id: `s${i}`, shape: s as never }))), seed)!;
  return featureFromRegion({ id: `f${n++}`, layerId: 'l', style: DEFAULT_STYLE, plane }, r, op, extent);
}
const rect = (x0: number, y0: number, x1: number, y1: number) => ({ type: 'polyline' as const, closed: true, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] });

describe('solid evaluation', () => {
  it('a box has 6 flat faces and 12 crease edges', () => {
    const box = feature(top, [rect(0, 0, 40, 20)], [1, 1], 'add', { type: 'depth', d: 10 });
    const { mesh } = evaluate([box], kernel);
    const a = analyze(mesh);
    expect(a.faces).toHaveLength(6);
    expect(a.faces.every((f) => f.kind === 'side' && f.outward)).toBe(true);
    expect(a.creases).toHaveLength(12);
  });

  it('a circle pushed through a plate makes a hole (cut through all)', () => {
    const plate = feature(top, [rect(0, 0, 40, 20)], [1, 1], 'add', { type: 'depth', d: 5 });
    // Circle sketched on the top face, cut downward through everything.
    const hole = feature(offsetFrame(top, 5), [{ type: 'circle', c: [20, 10], r: 4 }], [20, 10], 'cut', { type: 'throughAll', dir: -1 });
    const { mesh, failed } = evaluate([plate, hole], kernel);
    expect(failed).toEqual([]);
    const a = analyze(mesh);
    const flat = a.faces.filter((f) => f.kind === 'side');
    const topFace = flat.find((f) => f.normal[1] > 0.99)!;
    expect(topFace.holes).toHaveLength(1);
    expect(a.faces.some((f) => f.kind === 'curved' && f.owners!.includes(hole.id))).toBe(true);
    // A section through the middle shows the plate split by the hole.
    const sec = slice(mesh, { origin: [0, 2.5, 0], x: [1, 0, 0], y: [0, 0, -1] });
    expect(sec.length).toBe(2);
  });

  it('a pocket keeps a floor', () => {
    const block = feature(top, [rect(0, 0, 40, 40)], [1, 1], 'add', { type: 'depth', d: 20 });
    const pocket = feature(offsetFrame(top, 20), [rect(10, 10, 30, 30)], [20, 20], 'cut', { type: 'depth', d: -8 });
    const a = analyze(evaluate([block, pocket], kernel).mesh);
    const floor = a.faces.find((f) => f.kind === 'side' && f.normal[1] > 0.99 && Math.abs(f.outline[0][1] - 12) < 1e-6);
    expect(floor).toBeTruthy();
    expect(floor!.owners).toContain(pocket.id);
  });

  it('touching blocks join into one solid', () => {
    const a1 = feature(top, [rect(0, 0, 10, 10)], [1, 1], 'add', { type: 'depth', d: 10 });
    const a2 = feature(offsetFrame(top, 10), [rect(0, 0, 10, 10)], [1, 1], 'add', { type: 'depth', d: 10 });
    const an = analyze(evaluate([a1, a2], kernel).mesh);
    expect(an.faces.filter((f) => f.kind === 'side')).toHaveLength(6); // one tall box
  });

  it('cylinders get silhouette edges and an axis', () => {
    const cyl = feature(top, [{ type: 'circle', c: [0, 0], r: 10 }], [0, 0], 'add', { type: 'depth', d: 30 });
    const a = analyze(evaluate([cyl], kernel).mesh);
    const side = a.faces.find((f) => f.kind === 'curved')!;
    expect(side.axis).toBeTruthy();
    expect(Math.abs(side.axis!.d[1])).toBeCloseTo(1, 3);
    expect(Math.hypot(side.axis!.p[0], side.axis!.p[2])).toBeLessThan(0.5);
    const sil = silhouettes(a.smooth, { dir: [0, 0, -1] });
    expect(sil.length).toBeGreaterThanOrEqual(2);
  });

  it('works without the kernel: adds only', () => {
    const plate = feature(top, [rect(0, 0, 40, 20), { type: 'circle', c: [20, 10], r: 4 }], [1, 1], 'add', { type: 'depth', d: 5 });
    const a = analyze(evaluate([plate], null).mesh);
    expect(a.faces.find((f) => f.normal[1] > 0.99)!.holes).toHaveLength(1);
  });
});
