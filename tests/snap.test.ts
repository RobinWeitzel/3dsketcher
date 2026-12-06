import { describe, it, expect } from 'vitest';
import { SnapEngine, toPlane } from '../src/snap/snap';
import { presetFrame, offsetFrame, frameFromNormal } from '../src/geom/frame';
import { DEFAULT_STYLE, type Entity } from '../src/model/types';
import type { Vec2, Vec3 } from '../src/geom/vec';

const U = 0.5; // mm per px
const front = presetFrame('front');
// Orthographic projector looking down -Z at the front plane.
const project = (p: Vec3): Vec2 => [p[0] / U, -p[1] / U];
const toScreen = (p: Vec2): Vec2 => [p[0] / U, -p[1] / U];

const line = (id: string, a: Vec2, b: Vec2, plane = front): Entity =>
  ({ id, type: 'line', a, b, plane, layerId: 'l', style: DEFAULT_STYLE });

function engine(entities: Entity[], grid = true) {
  return new SnapEngine(() => entities, project, { enabled: true, grid, gridStep: 10, angleStep: 15, tolPx: 14 });
}
const q = (raw: Vec2, from?: Vec2) => ({ screen: toScreen(raw), plane: front, raw, unitsPerPx: U, from });

describe('SnapEngine', () => {
  const ents = [line('a', [0, 0], [100, 0]), line('b', [50, -50], [50, 50])];

  it('snaps to endpoints', () => {
    const r = engine(ents).snap(q([101.5, 2]));
    expect(r.kind).toBe('endpoint');
    expect(r.p).toEqual([100, 0]);
  });

  it('snaps to intersections', () => {
    const r = engine(ents).snap(q([52, 1.5]));
    expect(r.kind).toBe('intersection');
    expect(r.p[0]).toBeCloseTo(50);
    expect(r.p[1]).toBeCloseTo(0);
  });

  it('snaps onto an entity', () => {
    const r = engine(ents, false).snap(q([75, 2]));
    expect(r.kind).toBe('on');
    expect(r.p[1]).toBeCloseTo(0);
  });

  it('snaps to 15° angle rays from the previous point', () => {
    const r = engine([], false).snap(q([200, 52], [120, 30]));
    // 80,22 → ~15.4° → snaps to 15°
    expect(r.kind).toBe('angle');
    const ang = Math.atan2(r.p[1] - 30, r.p[0] - 120) * 180 / Math.PI;
    expect(ang).toBeCloseTo(15, 6);
  });

  it('snaps to the grid', () => {
    const r = engine([], true).snap(q([31.5, 18.6]));
    expect(r.kind).toBe('grid');
    expect(r.p).toEqual([30, 20]);
  });

  it('returns raw point when suspended', () => {
    const r = engine(ents).snap(q([101.5, 2]), true);
    expect(r.kind).toBe('free');
  });

  it('aligns with a recently used point', () => {
    const e = engine(ents, false);
    e.snap(q([100, 0])); // touch the endpoint
    const r = e.snap(q([100.0 + 3, 73]));
    expect(r.kind).toBe('align');
    expect(r.p[0]).toBeCloseTo(100);
  });

  it('uses points from other planes that lie on the active plane', () => {
    // A line on a plane perpendicular to the front plane, starting on it.
    const side = frameFromNormal([0, 0, 0], [1, 0, 0]);
    const e: Entity = { id: 's', type: 'line', a: [0, 0], b: [0, 40], plane: side, layerId: 'l', style: DEFAULT_STYLE };
    const r = engine([e], false).snap(q([1, 1]));
    expect(['endpoint', 'origin']).toContain(r.kind);
  });

  it('offers projections of off-plane points', () => {
    const back = offsetFrame(front, -100);
    const e = line('p', [40, 40], [80, 40], back);
    const r = engine([e], false).snap(q([41, 39]));
    expect(r.kind).toBe('projection');
    expect(r.p).toEqual([40, 40]);
  });

  it('maps coplanar entities between flipped frames', () => {
    const flipped = { origin: [0, 0, 0] as Vec3, x: [-1, 0, 0] as Vec3, y: [0, 1, 0] as Vec3 };
    const arc: Entity = { id: 'arc', type: 'arc', c: [0, 0], r: 10, start: 0, end: Math.PI / 2, plane: flipped, layerId: 'l', style: DEFAULT_STYLE };
    const s = toPlane(arc, front);
    expect(s.type).toBe('arc');
    if (s.type !== 'arc') return;
    // Arc from (-10,0) to (0,10) in front coords, CCW from 90° to 180°.
    expect(Math.cos(s.start) * 10).toBeCloseTo(0);
    expect(Math.sin(s.start) * 10).toBeCloseTo(10);
    expect(Math.cos(s.end) * 10).toBeCloseTo(-10);
  });
});
