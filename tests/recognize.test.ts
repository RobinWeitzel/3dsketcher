import { describe, it, expect } from 'vitest';
import { recognize } from '../src/recognize/recognize';
import { jitter, path, arcPts, segment } from './strokes';
import type { Vec2 } from '../src/geom/vec';

// Plane units: mm. Assume ~0.5 mm per screen pixel (typical zoom).
const U = 0.5;
const rec = (pts: Vec2[], force = false) => recognize(pts, { unitsPerPx: U, force, angleStep: 15 });

describe('recognize', () => {
  it('ignores taps', () => {
    expect(rec([[0, 0], [0.5, 0.2]])).toBeNull();
  });

  for (let seed = 1; seed <= 5; seed++) {
    it(`line (seed ${seed})`, () => {
      const r = rec(jitter(segment([0, 0], [120, 35], 60), 2.5, seed));
      expect(r?.kind).toBe('line');
      if (r?.shape.type !== 'line') return;
      expect(Math.hypot(r.shape.a[0], r.shape.a[1])).toBeLessThan(4);
      expect(Math.hypot(r.shape.b[0] - 120, r.shape.b[1] - 35)).toBeLessThan(4);
    });

    it(`circle (seed ${seed})`, () => {
      const r = rec(jitter(arcPts([50, 50], 40, 0.3, 0.3 + Math.PI * 2.05), 3, seed));
      expect(r?.kind).toBe('circle');
      if (r?.shape.type !== 'circle') return;
      expect(Math.abs(r.shape.r - 40)).toBeLessThan(3);
      expect(Math.hypot(r.shape.c[0] - 50, r.shape.c[1] - 50)).toBeLessThan(3);
    });

    it(`rectangle (seed ${seed})`, () => {
      const r = rec(jitter(path([0, 0], [100, 0], [100, 60], [0, 60], [0, 2]), 2.5, seed));
      expect(r?.kind).toBe('rectangle');
      if (r?.shape.type !== 'polyline') return;
      const xs = r.shape.pts.map((p) => p[0]);
      const ys = r.shape.pts.map((p) => p[1]);
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(94);
      expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(54);
      // Axis aligned after squaring up.
      for (let i = 0; i < 4; i++) {
        const a = r.shape.pts[i], b = r.shape.pts[(i + 1) % 4];
        expect(Math.min(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]))).toBeLessThan(1e-6);
      }
    });

    it(`arc (seed ${seed})`, () => {
      const r = rec(jitter(arcPts([0, 0], 60, 0.2, 2.2), 2, seed));
      expect(r?.kind).toBe('arc');
      if (r?.shape.type !== 'arc') return;
      expect(Math.abs(r.shape.r - 60)).toBeLessThan(5);
    });

    it(`L-shaped polyline (seed ${seed})`, () => {
      const r = rec(jitter(path([0, 0], [0, -80], [70, -80]), 2, seed));
      expect(r?.kind).toBe('polyline');
      if (r?.shape.type !== 'polyline') return;
      expect(r.shape.pts.length).toBe(3);
      expect(r.shape.closed).toBe(false);
    });

    it(`triangle (seed ${seed})`, () => {
      const r = rec(jitter(path([0, 0], [100, 0], [50, 80], [1, 1]), 2, seed));
      expect(r?.kind).toBe('polyline');
      if (r?.shape.type !== 'polyline') return;
      expect(r.shape.pts.length).toBe(3);
      expect(r.shape.closed).toBe(true);
    });

    it(`squiggle stays a curve (seed ${seed})`, () => {
      const pts: Vec2[] = [];
      for (let i = 0; i <= 120; i++) pts.push([i, 20 * Math.sin(i / 10)]);
      const r = rec(jitter(pts, 1, seed));
      expect(r?.kind).toBe('curve');
    });
  }

  it('reverse-drawn arc is stored CCW', () => {
    const r = rec(arcPts([0, 0], 50, 2.0, 0.5));
    expect(r?.kind).toBe('arc');
    if (r?.shape.type !== 'arc') return;
    expect(r.shape.start).toBeCloseTo(0.5, 1);
    expect(r.shape.end).toBeCloseTo(2.0, 1);
  });
});
