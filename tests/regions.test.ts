import { describe, it, expect } from 'vitest';
import { findRegions, regionAt, interiorPoint, pointInRegion } from '../src/geom/regions';
import type { RegionInput } from '../src/geom/regions';
import type { Vec2 } from '../src/geom/vec';

const line = (id: string, a: Vec2, b: Vec2): RegionInput => ({ id, shape: { type: 'line', a, b } });
const rect = (id: string, x0: number, y0: number, x1: number, y1: number): RegionInput =>
  ({ id, shape: { type: 'polyline', closed: true, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] } });

describe('regions', () => {
  it('four loose lines make one region', () => {
    const r = findRegions([line('a', [0, 0], [10, 0]), line('b', [10, 0], [10, 5]), line('c', [10, 5], [0, 5]), line('d', [0, 5], [0, 0])]);
    expect(r).toHaveLength(1);
    expect(r[0].area).toBeCloseTo(50);
    expect(r[0].sources.sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('lines that overshoot still close the region', () => {
    const r = findRegions([line('a', [-2, 0], [12, 0]), line('b', [10, -2], [10, 7]), line('c', [12, 5], [-2, 5]), line('d', [0, 7], [0, -2])]);
    expect(r).toHaveLength(1);
    expect(r[0].area).toBeCloseTo(50);
  });

  it('a circle inside a rectangle is a hole, and its own region', () => {
    const r = findRegions([rect('r', 0, 0, 40, 20), { id: 'c', shape: { type: 'circle', c: [20, 10], r: 5 } }]);
    expect(r).toHaveLength(2);
    const plate = regionAt(r, [2, 2])!;
    expect(plate.holes).toHaveLength(1);
    expect(plate.area).toBeCloseTo(800 - Math.PI * 25, 0);
    expect(plate.circles[1]).toEqual({ c: [20, 10], r: 5 });
    const disc = regionAt(r, [20, 10])!;
    expect(disc.holes).toHaveLength(0);
    expect(disc.circles[0]).toEqual({ c: [20, 10], r: 5 });
  });

  it('two overlapping rectangles make three regions', () => {
    const r = findRegions([rect('a', 0, 0, 10, 10), rect('b', 5, 5, 15, 15)]);
    expect(r).toHaveLength(3);
    expect(regionAt(r, [7, 7])!.area).toBeCloseTo(25);
    expect(regionAt(r, [2, 2])!.area).toBeCloseTo(75);
  });

  it('a line across a rectangle splits it; dangling lines are ignored', () => {
    const r = findRegions([rect('a', 0, 0, 10, 10), line('m', [5, 0], [5, 10]), line('x', [10, 10], [20, 20])]);
    expect(r).toHaveLength(2);
  });

  it('open shapes make no region', () => {
    expect(findRegions([line('a', [0, 0], [10, 0]), line('b', [10, 0], [10, 5])])).toHaveLength(0);
  });

  it('interior point lies inside the region, not in a hole', () => {
    const r = findRegions([rect('r', 0, 0, 40, 20), rect('h', 10, 2, 30, 18)]);
    const plate = regionAt(r, [2, 2])!;
    expect(pointInRegion(interiorPoint(plate), plate)).toBe(true);
  });
});
