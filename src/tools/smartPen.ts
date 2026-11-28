import { dist2, sub2, add2, scale2, dot2, norm2, type Vec2 } from '../geom/vec';
import { to3D } from '../geom/frame';
import { arcFrom3Points, arcSweep } from '../geom/curves';
import { fromAngle } from '../geom/vec';
import { recognize, freehandShape, type Recognized } from '../recognize/recognize';
import { AddEntities, ReplaceEntities } from '../commands/commands';
import type { Entity, Shape, Style } from '../model/types';
import type { PenEvent, Tool, ToolContext, Snapped } from './tool';
import { fmt, fmtAngle } from './tool';
import { describe, editSize, hasEditableSize } from './edit';

const HOLD_MS = 480;
const HOLD_STILL_PX = 5;

const INK: Style = { kind: 'solid', weight: 1, color: '#64748b' };

/**
 * Draw naturally; on pen-up the stroke becomes a clean line, arc, circle,
 * rectangle, polyline or smooth curve, with its ends snapped to existing
 * geometry. Pause at the end of a stroke (press and hold) to force a shape,
 * then keep moving to adjust it.
 */
export class SmartPenTool implements Tool {
  readonly id = 'pen';
  readonly name = 'Smart pen';

  private raw: Vec2[] = [];
  private screen: Vec2[] = [];
  private start: Snapped | null = null;
  private upp = 1;
  private drawing = false;
  private stillAt: Vec2 = [0, 0];
  /** Shape locked in by press-and-hold; following moves adjust it. */
  private held: Recognized | null = null;
  private holdTimer = 0;

  constructor(private ctx: ToolContext) {}

  hint() {
    return this.ctx.doc.settings.recognize
      ? 'Draw — strokes become clean lines, arcs, circles and rectangles. Hold at the end to force a shape.'
      : 'Freehand mode — shape detection is off.';
  }

  activate() {}
  deactivate() { this.cancel(); }

  cancel() {
    this.drawing = false;
    this.raw = [];
    this.screen = [];
    this.held = null;
    clearTimeout(this.holdTimer);
    this.ctx.view.clearPreview();
    this.ctx.overlay.clear();
  }

  hover(e: PenEvent) {
    const s = this.ctx.snapAt(e.px, { pointsOnly: true });
    this.ctx.overlay.set({ marker: s && s.res.kind !== 'free' ? { at: s.p3, kind: s.res.kind } : null, guides: s?.res.guides });
  }

  down(e: PenEvent) {
    const h = this.ctx.hit(e.px);
    if (!h) return;
    this.ctx.ui.hideChip();
    this.drawing = true;
    this.upp = h.upp;
    this.start = this.ctx.snapAt(e.px, { pointsOnly: true });
    this.raw = [h.p];
    this.screen = [e.px];
    this.held = null;
    this.markStill(e.px);
  }

  move(e: PenEvent) {
    if (!this.drawing) return;
    if (this.held) { this.adjustHeld(e); return; }
    for (const px of [...e.samples, e.px]) {
      const h = this.ctx.hit(px);
      if (!h) continue;
      const last = this.screen[this.screen.length - 1];
      if (dist2(last, px) < 0.75) continue;
      this.raw.push(h.p);
      this.screen.push(px);
    }
    if (dist2(this.stillAt, e.px) > HOLD_STILL_PX) this.markStill(e.px);
    this.ctx.view.setPreview([{ plane: this.ctx.doc.activePlane, shape: { type: 'freehand', pts: this.raw }, style: INK }]);
    this.ctx.overlay.clear();
  }

  private markStill(px: Vec2) {
    this.stillAt = px;
    clearTimeout(this.holdTimer);
    this.holdTimer = window.setTimeout(() => this.onHold(), HOLD_MS);
  }

  /** Press-and-hold: lock in the best shape now. */
  private onHold() {
    if (!this.drawing || this.held || !this.ctx.doc.settings.recognize) return;
    if (this.screenLength() < 20) return;
    const r = recognize(this.raw, { unitsPerPx: this.upp, force: true, angleStep: this.ctx.doc.settings.angleStep });
    if (!r) return;
    this.held = { kind: r.kind, shape: this.cleanup(r).shape };
    if (navigator.vibrate) navigator.vibrate(12);
    this.previewHeld();
  }

  private adjustHeld(e: PenEvent) {
    const h = this.held!;
    const s = h.shape;
    if (s.type === 'line') {
      const b = this.ctx.snapAt(e.px, { from: s.a });
      if (b) {
        h.shape = { ...s, b: b.p };
        this.ctx.overlay.set({
          marker: b.res.kind !== 'free' ? { at: b.p3, kind: b.res.kind } : null,
          guides: b.res.guides,
          labels: [{ at: b.p3, text: `${fmt(dist2(s.a, b.p))}  ${fmtAngle(Math.atan2(b.p[1] - s.a[1], b.p[0] - s.a[0]))}`, strong: true }],
        });
      }
    } else if (s.type === 'circle') {
      const p = this.ctx.snapAt(e.px, { from: s.c });
      if (p) {
        h.shape = { ...s, r: Math.max(dist2(s.c, p.p), 0.5) };
        this.ctx.overlay.set({ labels: [{ at: p.p3, text: `Ø ${fmt(h.shape.r * 2)}`, strong: true }] });
      }
    }
    this.previewHeld();
  }

  private previewHeld() {
    if (!this.held) return;
    this.ctx.view.setPreview([{ plane: this.ctx.doc.activePlane, shape: this.held.shape, style: this.ctx.style() }]);
  }

  up(_e: PenEvent) {
    if (!this.drawing) return;
    clearTimeout(this.holdTimer);
    this.drawing = false;
    this.ctx.view.clearPreview();
    this.ctx.overlay.clear();
    const raw = this.raw;
    if (this.held) {
      this.commit(this.held.shape, raw, this.held.kind);
      this.held = null;
      return;
    }
    if (this.screenLength() < 4) return; // a tap
    if (!this.ctx.doc.settings.recognize) {
      this.commit(freehandShape(raw, this.upp), raw, null);
      return;
    }
    const r = recognize(raw, { unitsPerPx: this.upp, angleStep: this.ctx.doc.settings.angleStep });
    if (!r) return;
    const clean = this.cleanup(r);
    this.commit(clean.shape, raw, clean.kind);
  }

  private screenLength(): number {
    let l = 0;
    for (let i = 1; i < this.screen.length; i++) l += dist2(this.screen[i - 1], this.screen[i]);
    return l;
  }

  /** Snap the recognised shape's key points to existing geometry, angles and the grid. */
  private cleanup(r: Recognized): Recognized {
    const ctx = this.ctx;
    if (ctx.snapSuspended()) return r;
    const s = r.shape;
    const startSnap = this.start && this.start.res.kind !== 'free' ? this.start.p : null;
    const pt = (p: Vec2, from?: Vec2, pointsOnly = false): Vec2 => {
      const q = ctx.snapPoint(p, { from, pointsOnly });
      return q ? q.p : p;
    };
    switch (s.type) {
      case 'line': {
        const a = startSnap ?? pt(s.a, undefined, true);
        const b = pt(s.b, a);
        return { kind: r.kind, shape: { type: 'line', a, b } };
      }
      case 'circle': {
        const c = pt(s.c, undefined, true);
        return { kind: r.kind, shape: { type: 'circle', c, r: niceRadius(s.r) } };
      }
      case 'arc': {
        const sweep = arcSweep(s.start, s.end);
        const pa = add2(s.c, fromAngle(s.start, s.r));
        const pb = add2(s.c, fromAngle(s.end, s.r));
        const pm = add2(s.c, fromAngle(s.start + sweep / 2, s.r));
        const a = pt(pa, undefined, true);
        const b = pt(pb, undefined, true);
        if (a === pa && b === pb) return r;
        const fit = arcFrom3Points(a, pm, b);
        return fit ? { kind: r.kind, shape: { type: 'arc', ...fit } } : r;
      }
      case 'polyline': {
        if (r.kind === 'rectangle') return { kind: r.kind, shape: { ...s, pts: this.cleanRect(s.pts, startSnap) } };
        const pts: Vec2[] = [];
        s.pts.forEach((v, i) => {
          if (i === 0 && startSnap) { pts.push(startSnap); return; }
          pts.push(pt(v, i > 0 ? pts[i - 1] : undefined));
        });
        return { kind: r.kind, shape: { ...s, pts } };
      }
      case 'spline': {
        if (s.closed) return r;
        const pts = s.pts.slice();
        pts[0] = startSnap ?? pt(pts[0], undefined, true);
        pts[pts.length - 1] = pt(pts[pts.length - 1], undefined, true);
        return { kind: r.kind, shape: { ...s, pts } };
      }
      default: return r;
    }
  }

  /**
   * Keep a rectangle rectangular while snapping: anchor one corner (the
   * snapped stroke start or the first corner that snaps), then size it from
   * the opposite corner if that snaps too, else round the sides to whole mm.
   */
  private cleanRect(pts: Vec2[], startSnap: Vec2 | null): Vec2[] {
    const ctx = this.ctx;
    const snapped = (v: Vec2): Vec2 | null => {
      const q = ctx.snapPoint(v, { pointsOnly: true });
      return q && q.res.kind !== 'free' ? q.p : null;
    };
    let ai = -1;
    let anchor: Vec2 | null = null;
    if (startSnap) {
      ai = 0;
      for (let i = 1; i < 4; i++) if (dist2(pts[i], startSnap) < dist2(pts[ai], startSnap)) ai = i;
      anchor = startSnap;
    } else {
      for (let i = 0; i < 4 && !anchor; i++) {
        const q = snapped(pts[i]);
        if (q) { ai = i; anchor = q; }
      }
    }
    if (!anchor) { ai = 0; anchor = pts[0]; }
    const p0 = pts[ai], p1 = pts[(ai + 1) % 4], p3 = pts[(ai + 3) % 4];
    const ux = norm2(sub2(p1, p0)), uy = norm2(sub2(p3, p0));
    let w = dist2(p0, p1), h = dist2(p0, p3);
    const opp = add2(anchor, add2(scale2(ux, w), scale2(uy, h)));
    const q = snapped(opp);
    if (q) {
      w = dot2(sub2(q, anchor), ux);
      h = dot2(sub2(q, anchor), uy);
    } else {
      w = Math.max(1, Math.round(w));
      h = Math.max(1, Math.round(h));
    }
    const c1 = add2(anchor, scale2(ux, w));
    const c3 = add2(anchor, scale2(uy, h));
    const out: Vec2[] = [];
    out[ai] = anchor;
    out[(ai + 1) % 4] = c1;
    out[(ai + 2) % 4] = add2(c1, scale2(uy, h));
    out[(ai + 3) % 4] = c3;
    return out;
  }

  private commit(shape: Shape, raw: Vec2[], kind: string | null) {
    const ctx = this.ctx;
    const ent = ctx.entity(shape);
    ctx.run(new AddEntities([ent]));
    ctx.snap.rememberDirection(ent);
    if (shape.type === 'line') ctx.snap.rememberPoint(to3D(ent.plane, shape.b));
    let current: Entity = ent;
    const actions = [];
    if (hasEditableSize(ent)) {
      actions.push({
        label: 'Set size', primary: true,
        run: async () => {
          const n = await editSize(ctx, current);
          if (n) { current = n; ctx.ui.chip(describe(n), [], 2500); }
        },
      });
    }
    if (kind !== null && raw.length > 1) {
      actions.push({
        label: 'Keep freehand',
        run: () => {
          const fh = { ...current, ...freehandShape(raw, this.upp) } as Entity;
          ctx.run(new ReplaceEntities([current], [fh]));
          current = fh;
          ctx.ui.hideChip();
        },
      });
    }
    ctx.ui.chip(describe(ent), actions, 5000);
  }
}

/** Round radii to clean values relative to their size. */
function niceRadius(r: number): number {
  const step = r < 10 ? 0.5 : r < 50 ? 1 : 2.5;
  return Math.max(step, Math.round(r / step) * step);
}
