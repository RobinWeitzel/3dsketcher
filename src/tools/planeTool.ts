import { dist2, sub3, scale3, dot3, cross3, norm3, len3, type Vec2, type Vec3 } from '../geom/vec';
import {
  Frame, frameNormal, to3D, offsetFrame, frameThroughLine, frameFromNormal, cloneFrame, frameFrom3Points, planeDistance,
} from '../geom/frame';
import { SetPlane } from '../commands/commands';
import type { Entity } from '../model/types';
import { fmt, type PenEvent, type Tool, type ToolContext, type ToolButton } from './tool';

/**
 * Place the work plane on existing geometry:
 *  - tap a point            → move the plane there (same orientation)
 *  - tap a line             → stand the plane up on that line (tap again to cycle)
 *  - tap a circle/arc/shape → use that shape's plane
 *  - drag on empty space    → offset the plane along its normal (grid steps)
 *  - "3 points" mode        → plane through three picked points
 */
export class PlaneTool implements Tool {
  readonly id = 'plane';
  readonly name = 'Work plane';

  private drag: { startPx: Vec2; start: Frame; t0: number; line: { p: Vec3; n: Vec3 } } | null = null;
  private cycle: { id: string; step: number } | null = null;
  private threePts: Vec3[] | null = null;

  constructor(private ctx: ToolContext) {}

  hint() {
    if (this.threePts) return `Tap point ${this.threePts.length + 1} of 3`;
    return 'Tap a point or line to put the plane there · drag to offset it';
  }
  activate() {}
  deactivate() { this.cancel(); }
  cancel() {
    this.drag = null;
    this.threePts = null;
    this.ctx.overlay.clear();
    this.ctx.view.setHighlight(new Map());
  }

  private target(px: Vec2): { kind: 'point'; p: Vec3; snapKind: string } | { kind: 'entity'; e: Entity } | null {
    const k = this.ctx.snap.pick3D(px, 16);
    if (k) return { kind: 'point', p: k.p, snapKind: k.kind };
    const e = this.ctx.view.pick(px, 12);
    if (e) return { kind: 'entity', e };
    return null;
  }

  hover(e: PenEvent) {
    const t = this.target(e.px);
    if (t?.kind === 'point') {
      this.ctx.overlay.set({ marker: { at: t.p, kind: t.snapKind as never }, dots: this.threePts ?? [] });
      this.ctx.view.setHighlight(new Map());
    } else if (t?.kind === 'entity') {
      this.ctx.overlay.set({ dots: this.threePts ?? [] });
      this.ctx.view.setHighlight(new Map([[t.e.id, '#2563eb']]));
    } else {
      this.ctx.overlay.set({ dots: this.threePts ?? [] });
      this.ctx.view.setHighlight(new Map());
    }
  }

  down(e: PenEvent) {
    const f = this.ctx.doc.activePlane;
    const h = this.ctx.hit(e.px);
    const anchor = h ? h.p3 : f.origin;
    const n = frameNormal(f);
    this.drag = { startPx: e.px, start: cloneFrame(f), t0: this.paramOnNormal(e.px, anchor, n) ?? 0, line: { p: anchor, n } };
  }

  /** Closest point between the pen ray and the normal line through `p`. */
  private paramOnNormal(px: Vec2, p: Vec3, n: Vec3): number | null {
    const r = this.ctx.vp.ray(px);
    const w = sub3(p, r.origin);
    const b = dot3(n, r.dir);
    const den = 1 - b * b;
    if (den < 0.02) return null; // looking straight down the normal
    return (b * dot3(w, r.dir) - dot3(w, n)) / den;
  }

  move(e: PenEvent) {
    const d = this.drag;
    if (!d || dist2(e.px, d.startPx) < 8) return;
    let off: number;
    const t = this.paramOnNormal(e.px, d.line.p, d.line.n);
    if (t !== null) off = t - d.t0;
    else off = -(e.px[1] - d.startPx[1]) * this.ctx.vp.unitsPerPx(d.start.origin);
    if (!this.ctx.snapSuspended()) {
      const g = this.ctx.doc.settings.gridStep;
      off = Math.round(off / g) * g;
    }
    // Also snap the offset so the plane passes through a hovered key point.
    const k = this.ctx.snapSuspended() ? null : this.ctx.snap.pick3D(e.px, 12);
    if (k) off = planeDistance(d.start, k.p);
    this.ctx.doc._setPlane(offsetFrame(d.start, off));
    this.ctx.overlay.set({
      labels: [{ at: offsetFrame(d.start, off).origin, text: `Offset ${fmt(off)}`, strong: true }],
      marker: k ? { at: k.p, kind: k.kind } : null,
    });
  }

  up(e: PenEvent) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (dist2(e.px, d.startPx) >= 8) {
      // Commit the offset as one undoable step.
      const after = cloneFrame(this.ctx.doc.activePlane);
      this.ctx.doc._setPlane(d.start);
      this.ctx.run(new SetPlane(d.start, after));
      this.ctx.overlay.clear();
      return;
    }
    this.tap(e.px);
  }

  private tap(px: Vec2) {
    const ctx = this.ctx;
    const cur = ctx.doc.activePlane;
    const t = this.target(px);
    if (this.threePts) {
      const p = t?.kind === 'point' ? t.p : ctx.hit(px)?.p3;
      if (!p) return;
      this.threePts.push(p);
      if (this.threePts.length === 3) {
        const f = frameFrom3Points(this.threePts[0], this.threePts[1], this.threePts[2]);
        this.threePts = null;
        if (f) this.set(f, 'Plane through 3 points');
        else ctx.ui.toast('Points are in a line — pick three that span a plane');
      }
      this.hover({ px, samples: [], pressure: 0, time: 0 });
      return;
    }
    if (!t) return;
    if (t.kind === 'point') {
      this.set({ ...cloneFrame(cur), origin: t.p }, 'Plane moved to point');
      return;
    }
    const e = t.e;
    const seg = this.segmentUnder(e, px);
    if (seg) {
      const [a, b] = seg;
      const key = `${e.id}:${a.join()}`;
      const step = this.cycle?.id === key ? (this.cycle.step + 1) % 3 : 0;
      this.cycle = { id: key, step };
      const dir = norm3(sub3(b, a));
      const own = frameNormal(e.plane);
      let f: Frame;
      let msg: string;
      if (step === 0) {
        // Wall standing on the line, perpendicular to the line's own plane.
        f = frameThroughLine(a, b, cross3(dir, own));
        msg = 'Plane stands on the line · tap again to rotate';
      } else if (step === 1) {
        f = frameThroughLine(a, b, own);
        msg = 'Plane through the line, flat · tap again for a cross-section';
      } else {
        // Cross-section: perpendicular to the line at its nearer end.
        const h = ctx.hit(px);
        const atB = h ? len3(sub3(h.p3, b)) < len3(sub3(h.p3, a)) : false;
        f = frameFromNormal(atB ? b : a, dir);
        msg = 'Cross-section at the line end · tap again to stand up';
      }
      this.set(alignToView(f, ctx.vp.cameraPosition()), msg);
      return;
    }
    // Circles, arcs, polylines, curves: their own plane, origin at a natural point.
    const origin =
      e.type === 'circle' || e.type === 'arc' ? to3D(e.plane, e.c)
      : e.type === 'polyline' ? to3D(e.plane, e.pts[0])
      : to3D(e.plane, (e as { pts: Vec2[] }).pts[0]);
    this.set({ ...cloneFrame(e.plane), origin }, 'Plane set to the shape');
  }

  /** The straight segment of a line or polyline nearest to the pen (3D). */
  private segmentUnder(e: Entity, px: Vec2): [Vec3, Vec3] | null {
    let segs: [Vec2, Vec2][] = [];
    if (e.type === 'line') segs = [[e.a, e.b]];
    else if (e.type === 'polyline') {
      const n = e.pts.length;
      for (let i = 0; i < (e.closed ? n : n - 1); i++) segs.push([e.pts[i], e.pts[(i + 1) % n]]);
    }
    let best: [Vec3, Vec3] | null = null;
    let bd = Infinity;
    for (const [p, q] of segs) {
      const a = to3D(e.plane, p), b = to3D(e.plane, q);
      const sa = this.ctx.vp.project(a), sb = this.ctx.vp.project(b);
      if (!sa || !sb) continue;
      const d = segDist(px, sa, sb);
      if (d < bd) { bd = d; best = [a, b]; }
    }
    return best;
  }

  private set(f: Frame, msg: string) {
    this.ctx.run(new SetPlane(this.ctx.doc.activePlane, f));
    this.ctx.ui.toast(msg);
  }

  contextButtons(): ToolButton[] {
    return [
      { id: 'three', label: '3 points', icon: 'triangle', active: !!this.threePts, run: () => { this.threePts = this.threePts ? null : []; this.ctx.ui.refreshContext(); } },
    ];
  }
}

/**
 * Orient a new plane for comfortable drawing: its v axis points up (world +Y)
 * where possible, and its normal faces the camera.
 */
function alignToView(f: Frame, cam: Vec3): Frame {
  let { x, y } = f;
  // v up: flipping y alone would mirror the frame, so flip x too (180° turn about the normal).
  if (y[1] < -1e-6) { x = scale3(x, -1); y = scale3(y, -1); }
  const g: Frame = { origin: f.origin, x, y };
  if (dot3(sub3(cam, f.origin), frameNormal(g)) >= 0) return g;
  // Face the camera: mirror the u axis (normal flips, v stays up).
  return { origin: f.origin, x: scale3(x, -1), y };
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
