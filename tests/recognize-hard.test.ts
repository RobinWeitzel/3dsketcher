import { describe, it, expect } from 'vitest';
import { recognize } from '../src/recognize/recognize';
import { jitter, path, arcPts } from './strokes';
import { rotate2, type Vec2 } from '../src/geom/vec';

const U = 0.5;
const rec = (pts: Vec2[], force = false) => recognize(pts, { unitsPerPx: U, force, angleStep: 15 });

describe('recognize – harder cases', () => {
  for (let seed = 11; seed <= 15; seed++) {
    it(`rectangle started mid-edge (seed ${seed})`, () => {
      const r = rec(jitter(path([50, 0], [100, 0], [100, 60], [0, 60], [0, 0], [48, 0]), 2, seed));
      expect(r?.kind).toBe('rectangle');
    });

    it(`rectangle rotated 30° keeps 30° (seed ${seed})`, () => {
      const pts = path([0, 0], [100, 0], [100, 50], [0, 50], [0, 1]).map((p) => rotate2(p, Math.PI / 6));
      const r = rec(jitter(pts, 2, seed));
      expect(r?.kind).toBe('rectangle');
      if (r?.shape.type !== 'polyline') return;
      const [a, b] = r.shape.pts;
      const ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      const folded = ((ang % 90) + 90) % 90;
      expect(Math.min(Math.abs(folded - 30), Math.abs(folded - 60))).toBeLessThan(1e-6);
    });

    it(`sloppy circle with overshoot (seed ${seed})`, () => {
      const r = rec(jitter(arcPts([0, 0], 25, 0, Math.PI * 2.2, 70), 2.5, seed));
      expect(r?.kind).toBe('circle');
    });

    it(`U-shape (seed ${seed})`, () => {
      const r = rec(jitter(path([0, 80], [0, 0], [60, 0], [60, 80]), 2, seed));
      expect(r?.kind).toBe('polyline');
      if (r?.shape.type !== 'polyline') return;
      expect(r.shape.pts.length).toBe(4);
    });

    it(`hold-to-snap forces a wobbly line (seed ${seed})`, () => {
      const r = rec(jitter(path([0, 0], [100, 10]), 7, seed), true);
      expect(r?.kind).toBe('line');
    });
  }
});
