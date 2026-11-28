import { Vec2, add2, sub2, scale2, norm2, perp2, dist2, fromAngle, mid2 } from './vec';
import type { Shape } from '../model/types';

export interface DimGraphics {
  /** Polylines to draw (extension lines, dimension line, arrows). */
  lines: Vec2[][];
  /** Label anchor in plane coordinates. */
  label: Vec2;
  text: string;
}

export function fmtMM(v: number): string {
  const a = Math.abs(v);
  const s = a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2);
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

function arrow(tip: Vec2, dir: Vec2, size: number): Vec2[] {
  // Open arrowhead pointing along dir, ending at tip.
  const back = scale2(dir, -size);
  const side = scale2(perp2(dir), size * 0.35);
  return [add2(add2(tip, back), side), tip, sub2(add2(tip, back), side)];
}

/** Drawing for a dimension annotation, or null for ordinary shapes. */
export function dimGraphics(s: Shape): DimGraphics | null {
  if (s.type === 'dimLinear') {
    const len = dist2(s.a, s.b);
    if (len < 1e-9) return null;
    const d = norm2(sub2(s.b, s.a));
    const n = perp2(d);
    const pa = add2(s.a, scale2(n, s.off));
    const pb = add2(s.b, scale2(n, s.off));
    const ext = Math.sign(s.off || 1) * Math.min(3, Math.abs(s.off) * 0.3 + 1);
    const gap = Math.sign(s.off || 1) * Math.min(1.5, Math.abs(s.off) * 0.2);
    const size = Math.max(1.2, Math.min(5, len * 0.08));
    return {
      lines: [
        [add2(s.a, scale2(n, gap)), add2(pa, scale2(n, ext))],
        [add2(s.b, scale2(n, gap)), add2(pb, scale2(n, ext))],
        [pa, pb],
        arrow(pa, scale2(d, -1), size),
        arrow(pb, d, size),
      ],
      label: mid2(pa, pb),
      text: fmtMM(len),
    };
  }
  if (s.type === 'dimRadial') {
    const u = fromAngle(s.angle);
    const p = add2(s.c, scale2(u, s.r));
    const size = Math.max(1.2, Math.min(5, s.r * 0.25));
    const outer = add2(s.c, scale2(u, s.r * 1.35 + 4));
    const lines: Vec2[][] = s.diameter
      ? [[sub2(s.c, scale2(u, s.r)), outer], arrow(p, u, size), arrow(sub2(s.c, scale2(u, s.r)), scale2(u, -1), size)]
      : [[s.c, outer], arrow(p, u, size)];
    return { lines, label: outer, text: `${s.diameter ? 'Ø' : 'R'}${fmtMM(s.diameter ? s.r * 2 : s.r)}` };
  }
  return null;
}
