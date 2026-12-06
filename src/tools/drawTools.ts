import { dist2, sub2, angle2, type Vec2, type Vec3 } from '../geom/vec';
import { to3D } from '../geom/frame';
import { arcFrom3Points } from '../geom/curves';
import { AddEntities, RemoveEntities } from '../commands/commands';
import type { Shape } from '../model/types';
import type { OverlayLabel } from '../view/overlay';
import { fmt, fmtAngle, type PenEvent, type Snapped, type Tool, type ToolContext } from './tool';
import { describe, editSize, hasEditableSize } from './edit';

const TAP_PX = 8;

function marker(s: Snapped | null) {
  return s && s.res.kind !== 'free' ? { at: s.p3, kind: s.res.kind } : null;
}

function offerSize(ctx: ToolContext, e: ReturnType<ToolContext['entity']>) {
  if (!hasEditableSize(e)) { ctx.ui.chip(describe(e), [], 2500); return; }
  let cur = e;
  ctx.ui.chip(describe(e), [{
    label: 'Set size', primary: true,
    run: async () => { const n = await editSize(ctx, cur); if (n) { cur = n; ctx.ui.chip(describe(n), [], 2500); } },
  }], 4000);
}

/**
 * Line chain: tap–tap–tap or drag segments. Tap the last point (or press
 * Escape) to finish; tapping the first point closes the outline.
 */
export class LineTool implements Tool {
  readonly id = 'line';
  readonly name = 'Line';
  private last: Vec2 | null = null;
  private first: Vec2 | null = null;
  private downPx: Vec2 = [0, 0];
  private pressed = false;
  private segments = 0;

  constructor(private ctx: ToolContext) {}

  busy() { return this.last !== null; }
  hint() {
    return this.last ? 'Tap the next point · tap the last point again to finish' : 'Tap or drag to start a line';
  }
  activate() {}
  deactivate() { this.cancel(); }
  cancel() {
    if (this.segments > 0) this.ctx.ui.hideChip();
    this.last = this.first = null;
    this.segments = 0;
    this.pressed = false;
    this.ctx.view.clearPreview();
    this.ctx.overlay.clear();
    this.ctx.ui.refreshContext();
  }

  private track(px: Vec2) {
    const s = this.ctx.snapAt(px, { from: this.last ?? undefined });
    if (!s) return null;
    const labels: OverlayLabel[] = [];
    const dots: Vec3[] = [];
    if (this.last) {
      const plane = this.ctx.doc.activePlane;
      this.ctx.view.setPreview([{ plane, shape: { type: 'line', a: this.last, b: s.p }, style: this.ctx.style() }]);
      labels.push({ at: s.p3, text: `${fmt(dist2(this.last, s.p))}  ${fmtAngle(angle2(sub2(s.p, this.last)))}`, strong: true });
      dots.push(to3D(plane, this.last));
    }
    this.ctx.overlay.set({ marker: marker(s), guides: s.res.guides, labels, dots });
    return s;
  }

  hover(e: PenEvent) { this.track(e.px); }

  down(e: PenEvent) {
    this.pressed = true;
    this.downPx = e.px;
    if (!this.last) {
      const s = this.ctx.snapAt(e.px);
      if (!s) return;
      this.last = this.first = s.p;
      this.ctx.ui.refreshContext();
    }
    this.track(e.px);
  }

  move(e: PenEvent) { if (this.pressed) this.track(e.px); }

  up(e: PenEvent) {
    if (!this.pressed || !this.last) return;
    this.pressed = false;
    const s = this.ctx.snapAt(e.px, { from: this.last });
    if (!s) return;
    const tap = dist2(e.px, this.downPx) < TAP_PX;
    const lastScreen = this.ctx.vp.project(to3D(this.ctx.doc.activePlane, this.last));
    const onLast = lastScreen && dist2(lastScreen, e.px) < 14;
    if (onLast) {
      // First tap of a chain sets the start; tapping the last point again finishes.
      if (this.segments > 0 || !tap) this.cancel();
      return;
    }
    const ent = this.ctx.entity({ type: 'line', a: this.last, b: s.p });
    this.ctx.run(new AddEntities([ent]));
    this.ctx.snap.rememberDirection(ent);
    this.segments++;
    const closed = this.first && dist2(s.p, this.first) < 1e-6 && this.segments > 1;
    if (closed) { this.cancel(); return; }
    this.last = s.p;
    this.ctx.ui.chip(describe(ent), [
      { label: 'Set size', run: () => { void editSize(this.ctx, ent).then((n) => { if (n && n.type === 'line') this.last = n.b; }); } },
      { label: 'Done', primary: true, run: () => { this.cancel(); this.ctx.ui.hideChip(); } },
    ], 0);
    this.track(e.px);
  }

  contextButtons() {
    return this.last ? [{ id: 'done', label: 'Finish', icon: 'check', run: () => { this.cancel(); this.ctx.ui.hideChip(); } }] : [];
  }
}

/**
 * Tool that collects N points (tap–tap or press–drag–release for each) and
 * builds a shape from them, with a live preview.
 */
abstract class MultiPointTool implements Tool {
  abstract readonly id: string;
  abstract readonly name: string;
  protected pts: Vec2[] = [];
  private pressed = false;
  private downPx: Vec2 = [0, 0];

  constructor(protected ctx: ToolContext, private count: number) {}

  abstract hint(): string;
  protected abstract build(pts: Vec2[]): Shape | null;
  protected abstract labels(pts: Vec2[], cur: Snapped): OverlayLabel[];
  /** Point used for angle snapping of the next point. */
  protected from(): Vec2 | undefined { return this.pts[this.pts.length - 1]; }

  activate() {}
  deactivate() { this.cancel(); }
  busy() { return this.pts.length > 0; }
  cancel() {
    this.pts = [];
    this.pressed = false;
    this.ctx.view.clearPreview();
    this.ctx.overlay.clear();
  }

  private track(px: Vec2) {
    const s = this.ctx.snapAt(px, { from: this.from() });
    if (!s) return null;
    const plane = this.ctx.doc.activePlane;
    const shape = this.pts.length ? this.build([...this.pts, s.p]) : null;
    if (shape) this.ctx.view.setPreview([{ plane, shape, style: this.ctx.style() }]);
    else this.ctx.view.clearPreview();
    this.ctx.overlay.set({
      marker: marker(s), guides: s.res.guides,
      labels: this.pts.length ? this.labels(this.pts, s) : [],
      dots: this.pts.map((p) => to3D(plane, p)),
    });
    return s;
  }

  hover(e: PenEvent) { this.track(e.px); }

  down(e: PenEvent) {
    this.pressed = true;
    this.downPx = e.px;
    if (this.pts.length === 0) {
      const s = this.ctx.snapAt(e.px);
      if (!s) return;
      this.pts.push(s.p);
    }
    this.track(e.px);
  }

  move(e: PenEvent) { if (this.pressed) this.track(e.px); }

  up(e: PenEvent) {
    if (!this.pressed) return;
    this.pressed = false;
    const s = this.ctx.snapAt(e.px, { from: this.from() });
    if (!s) return;
    const lastP = this.pts[this.pts.length - 1];
    if (dist2(e.px, this.downPx) < TAP_PX && this.pts.length === 1 && dist2(s.p, lastP) < 1e-6) return;
    if (dist2(s.p, lastP) < 1e-6) return;
    this.pts.push(s.p);
    if (this.pts.length >= this.count) {
      const shape = this.build(this.pts);
      this.cancel();
      if (shape) {
        const ent = this.ctx.entity(shape);
        this.ctx.run(new AddEntities([ent]));
        offerSize(this.ctx, ent);
      }
    }
    this.track(e.px);
  }
}

export class RectTool extends MultiPointTool {
  readonly id = 'rect';
  readonly name = 'Rectangle';
  constructor(ctx: ToolContext) { super(ctx, 2); }
  hint() { return this.pts.length ? 'Tap the opposite corner (45° gives a square)' : 'Tap or drag corner to corner'; }
  protected build([a, b]: Vec2[]): Shape | null {
    if (Math.abs(a[0] - b[0]) < 1e-6 || Math.abs(a[1] - b[1]) < 1e-6) return null;
    return { type: 'polyline', closed: true, pts: [a, [b[0], a[1]], b, [a[0], b[1]]] };
  }
  protected labels([a]: Vec2[], cur: Snapped): OverlayLabel[] {
    const w = Math.abs(cur.p[0] - a[0]), h = Math.abs(cur.p[1] - a[1]);
    return [{ at: cur.p3, text: `${fmt(w).replace(' mm', '')} × ${fmt(h)}`, strong: true }];
  }
}

export class CircleTool extends MultiPointTool {
  readonly id = 'circle';
  readonly name = 'Circle';
  constructor(ctx: ToolContext) { super(ctx, 2); }
  hint() { return this.pts.length ? 'Tap to set the radius' : 'Tap or drag from the center'; }
  protected build([c, p]: Vec2[]): Shape | null {
    const r = dist2(c, p);
    return r > 1e-6 ? { type: 'circle', c, r } : null;
  }
  protected labels([c]: Vec2[], cur: Snapped): OverlayLabel[] {
    return [{ at: cur.p3, text: `Ø ${fmt(dist2(c, cur.p) * 2)}`, strong: true }];
  }
}

export class ArcTool extends MultiPointTool {
  readonly id = 'arc';
  readonly name = 'Arc';
  constructor(ctx: ToolContext) { super(ctx, 3); }
  hint() {
    return ['Tap the arc start', 'Tap the arc end', 'Tap a point on the arc'][Math.min(this.pts.length, 2)];
  }
  protected from(): Vec2 | undefined { return this.pts.length === 1 ? this.pts[0] : undefined; }
  protected build(pts: Vec2[]): Shape | null {
    if (pts.length === 2) return { type: 'line', a: pts[0], b: pts[1] };
    const f = arcFrom3Points(pts[0], pts[2], pts[1]);
    return f ? { type: 'arc', ...f } : null;
  }
  protected labels(pts: Vec2[], cur: Snapped): OverlayLabel[] {
    if (pts.length === 1) return [{ at: cur.p3, text: `Chord ${fmt(dist2(pts[0], cur.p))}`, strong: true }];
    const f = arcFrom3Points(pts[0], cur.p, pts[1]);
    return f ? [{ at: cur.p3, text: `R ${fmt(f.r)}`, strong: true }] : [];
  }
}

/** Erase whole entities by touching or swiping over them. */
export class EraserTool implements Tool {
  readonly id = 'eraser';
  readonly name = 'Eraser';
  private hits = new Map<string, ReturnType<ToolContext['entity']>>();
  private pressed = false;
  constructor(private ctx: ToolContext) {}
  hint() { return 'Touch or swipe across lines to erase them'; }
  activate() {}
  deactivate() { this.cancel(); }
  cancel() {
    this.hits.clear();
    this.pressed = false;
    this.ctx.view.setHighlight(new Map());
    this.ctx.overlay.clear();
  }
  private grab(px: Vec2) {
    const e = this.ctx.view.pick(px, 14);
    if (e && !this.hits.has(e.id)) {
      this.hits.set(e.id, e);
      this.ctx.view.setHighlight(new Map([...this.hits.keys()].map((id) => [id, '#ef4444'])));
    }
  }
  hover(e: PenEvent) {
    const hit = this.ctx.view.pick(e.px, 14);
    this.ctx.view.setHighlight(hit ? new Map([[hit.id, '#f87171']]) : new Map());
  }
  down(e: PenEvent) { this.pressed = true; this.hits.clear(); this.grab(e.px); }
  move(e: PenEvent) { if (this.pressed) for (const p of [...e.samples, e.px]) this.grab(p); }
  up() {
    if (!this.pressed) return;
    const list = [...this.hits.values()];
    this.cancel();
    if (list.length) this.ctx.run(new RemoveEntities(list));
  }
}

/** Measure distances between snapped points in 3D. */
export class MeasureTool implements Tool {
  readonly id = 'measure';
  readonly name = 'Measure';
  private a: Snapped | null = null;
  private result: { a: Vec3; b: Vec3 } | null = null;
  constructor(private ctx: ToolContext) {}
  hint() { return this.a ? 'Tap the second point' : 'Tap two points to measure'; }
  activate() {}
  deactivate() { this.cancel(); }
  cancel() { this.a = null; this.result = null; this.ctx.overlay.clear(); }

  private show(b: Snapped | null) {
    const st: Parameters<ToolContext['overlay']['set']>[0] = { marker: marker(b), guides: b?.res.guides ?? [] };
    const pair = this.a && b ? { a: this.a.p3, b: b.p3 } : this.result;
    if (pair) {
      const d = sub3(pair.b, pair.a);
      st.guides = [...(st.guides ?? []), { a: pair.a, b: pair.b }];
      st.dots = [pair.a, pair.b];
      const mid: Vec3 = [(pair.a[0] + pair.b[0]) / 2, (pair.a[1] + pair.b[1]) / 2, (pair.a[2] + pair.b[2]) / 2];
      st.labels = [{ at: mid, text: fmt(Math.hypot(...d)), strong: true },
        { at: mid, dy: 10, text: `Δx ${fmt(d[0])}  Δy ${fmt(d[1])}  Δz ${fmt(d[2])}` }];
    }
    this.ctx.overlay.set(st);
  }

  private pick(px: Vec2): Snapped | null {
    // Prefer true 3D key points anywhere in the model, then the active plane.
    const k = this.ctx.snap.pick3D(px, 14);
    if (k) {
      return { p: [0, 0], p3: k.p, res: { p: [0, 0], kind: k.kind, guides: [], entityId: k.id }, upp: 1 };
    }
    return this.ctx.snapAt(px);
  }
  hover(e: PenEvent) { this.show(this.pick(e.px)); }
  down(e: PenEvent) { this.show(this.pick(e.px)); }
  move(e: PenEvent) { this.show(this.pick(e.px)); }
  up(e: PenEvent) {
    const s = this.pick(e.px);
    if (!s) return;
    if (!this.a) { this.a = s; this.result = null; }
    else { this.result = { a: this.a.p3, b: s.p3 }; this.a = null; }
    this.show(s);
  }
}

function sub3(a: Vec3, b: Vec3): Vec3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
