import type { Vec2 } from '../src/geom/vec';

/** Deterministic PRNG so tests are stable. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Hand-like jitter: low-frequency wobble plus small high-frequency noise,
 * amplitude in plane units.
 */
export function jitter(pts: Vec2[], amp: number, seed = 1): Vec2[] {
  const r = rng(seed);
  let wx = 0, wy = 0;
  return pts.map((p) => {
    wx = wx * 0.85 + (r() - 0.5) * amp * 0.6;
    wy = wy * 0.85 + (r() - 0.5) * amp * 0.6;
    return [p[0] + wx + (r() - 0.5) * amp * 0.3, p[1] + wy + (r() - 0.5) * amp * 0.3];
  });
}

export function segment(a: Vec2, b: Vec2, n = 30): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) out.push([a[0] + (b[0] - a[0]) * (i / n), a[1] + (b[1] - a[1]) * (i / n)]);
  return out;
}

export function path(...corners: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 1; i < corners.length; i++) {
    const s = segment(corners[i - 1], corners[i], 30);
    out.push(...(i === 1 ? s : s.slice(1)));
  }
  return out;
}

export function arcPts(c: Vec2, r: number, a0: number, a1: number, n = 80): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = a0 + ((a1 - a0) * i) / n;
    out.push([c[0] + Math.cos(t) * r, c[1] + Math.sin(t) * r]);
  }
  return out;
}
