import { dist2, sub3, dot3, norm3, type Vec2, type Vec3 } from '../geom/vec';
import { to2D, to3D, frameNormal, rayPlane, coplanar, planeDistance, type Frame } from '../geom/frame';
import { lineLine } from '../geom/curves';
import { trim, fillet } from '../geom/ops';
import { canExtrude, expand } from '../geom/entities';
import { toPlane } from '../snap/snap';
import { AddEntities, Batch, RemoveEntities, ReplaceEntities } from '../commands/commands';
import { newId, isDimension, type Entity, type Shape } from '../model/types';
import { pickPoint, segmentsOf, planeForPoints, type Segment3 } from './pick';
import { describe } from './edit';
import { fmt, type PenEvent, type Tool, type ToolButton, type ToolContext } from './tool';

/** Shape as a fresh entity on a given plane, inheriting layer/style from `like`. */
function entityOn(like: Entity, plane: Frame, s: Shape): Entity {
  return { ...(s as object), id: newId(), layerId: like.layerId, style: like.style, plane } as Entity;
}

/** Split a polyline into separate line entities. */
function explode(e: Entity): Entity[] {
  if (e.type !== 'polyline') return [e];
  const n = e.pts.length;
  const out: Entity[] = [];
  for (let i = 0; i < (e.closed ? n : n - 1); i++) out.push(entityOn(e, e.plane, { type: 'line', a: e.pts[i], b: e.pts[(i + 1) % n] }));
  return out;
}

// ── Trim ─────────────────────────────────────────────────────────

/** Tap a piece of a line, arc or circle to cut it back to the nearest intersections. */
export class TrimTool implements Tool {
  readonly id = 'trim';
  readonly name = 'Trim';
  constructor(private ctx: ToolContext) {}
  hint() { return 'Tap the piece of a line, arc or circle to remove (up to the nearest crossings)'; }
  activate() {}
  deactivate() { this.cancel(); }
  cancel() { this.ctx.view.setHighlight(new Map()); this.ctx.overlay.clear(); }
  private target(px: Vec2) {
    return this.ctx.view.pick(px, 14, (e) => !e.extrude && ['line', 'polyline', 'arc', 'circle'].includes(e.type));
  }
  hover(e: PenEvent) {
    const t = this.target(e.px);
    this.ctx.view.setHighlight(t ? new Map([[t.id, '#ef4444']]) : new Map());
  }
  down() {}
  move(e: PenEvent) { this.hover(e); }
  up(ev: PenEvent) {
    const ctx = this.ctx;
    const t = this.target(ev.px);
    if (!t) return;
    const r = ctx.vp.ray(ev.px);
    const hit = rayPlane(t.plane, r.origin, r.dir);
    if (!hit) return;
    const tap = to2D(t.plane, hit);
    // Pieces of the target (a polyline is exploded so one segment can be cut).
    const pieces = explode(t);
    let victim = pieces[0];
    if (pieces.length > 1) {
      let bd = Infinity;
      for (const p of pieces) {
        if (p.type !== 'line') continue;
        const sa = ctx.vp.project(to3D(p.plane, p.a)), sb = ctx.vp.project(to3D(p.plane, p.b));
        if (!sa || !sb) continue;
        const d = segScreenDist(ev.px, sa, sb);
        if (d < bd) { bd = d; victim = p; }
      }
    }
    const others = pieces.filter((p) => p !== victim);
    const cutters: Shape[] = [];
    for (const e of ctx.doc.visibleEntities()) {
      if (e.id === t.id || isDimension(e)) continue;
      for (const part of expand(e)) if (coplanar(part.plane, t.plane)) cutters.push(toPlane(part, t.plane));
    }
    for (const o of others) cutters.push(toPlane(o, t.plane));
    const res = trim(toPlane(victim, t.plane), cutters, tap);
    if (!res) { ctx.ui.toast('That shape cannot be trimmed'); return; }
    const added = [...others, ...res.map((s) => entityOn(t, t.plane, s))];
    ctx.run(new Batch('Trim', [new RemoveEntities([t]), new AddEntities(added)]));
    this.hover(ev);
  }
}

// ── Fillet ───────────────────────────────────────────────────────

/** Tap near a corner between two straight lines to round it. */
export class FilletTool implements Tool {
  readonly id = 'fillet';
  readonly name = 'Fillet';
  private radius = 5;
  constructor(private ctx: ToolContext) {}
  hint() { return `Tap inside a corner to round it with R ${fmt(this.radius)}`; }
  activate() {}
  deactivate() { this.cancel(); }
  cancel() { this.ctx.overlay.clear(); this.ctx.view.setHighlight(new Map()); }

  /** Best pair of coplanar segments whose corner is near the pen. */
  private corner(px: Vec2): { s1: Segment3; s2: Segment3; P: Vec3 } | null {
    const ctx = this.ctx;
    const segs: Segment3[] = [];
    for (const e of ctx.doc.visibleEntities()) for (const s of segmentsOf(e)) segs.push(s);
    let best: { s1: Segment3; s2: Segment3; P: Vec3 } | null = null;
    let bd = 60;
    for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) {
        const s1 = segs[i], s2 = segs[j];
        if (!coplanar(s1.e.plane, s2.e.plane)) continue;
        const f = s1.e.plane;
        const a1 = to2D(f, s1.a), b1 = to2D(f, s1.b), a2 = to2D(f, s2.a), b2 = to2D(f, s2.b);
        const x = lineLine(a1, [b1[0] - a1[0], b1[1] - a1[1]], a2, [b2[0] - a2[0], b2[1] - a2[1]]);
        if (!x) continue;
        // The corner must be on (or at the end of) both segments.
        if (x.t < -0.02 || x.t > 1.02 || x.s < -0.02 || x.s > 1.02) continue;
        const P = to3D(f, x.p);
        const sp = ctx.vp.project(P);
        if (!sp) continue;
        const d = dist2(sp, px);
        if (d < bd) { bd = d; best = { s1, s2, P }; }
      }
    }
    return best;
  }

  hover(e: PenEvent) {
    const c = this.corner(e.px);
    this.ctx.overlay.set({ marker: c ? { at: c.P, kind: 'intersection' } : null });
    this.ctx.view.setHighlight(c ? new Map([[c.s1.e.id, '#db2777'], [c.s2.e.id, '#db2777']]) : new Map());
  }
  down() {}
  move(e: PenEvent) { this.hover(e); }
  up(ev: PenEvent) {
    const ctx = this.ctx;
    const c = this.corner(ev.px);
    if (!c) { ctx.ui.toast('Tap close to a corner between two straight lines'); return; }
    const f = c.s1.e.plane;
    const r = ctx.vp.ray(ev.px);
    const hit = rayPlane(f, r.origin, r.dir);
    if (!hit) return;
    const L = (s: Segment3) => ({ type: 'line' as const, a: to2D(f, s.a), b: to2D(f, s.b) });
    const res = fillet(L(c.s1), L(c.s2), this.radius, to2D(f, hit));
    if (!res) { ctx.ui.toast('Radius too large for this corner'); return; }
    // Replace the two segments (exploding polylines) with trimmed lines + arc.
    const removed = new Map<string, Entity>();
    const added: Entity[] = [];
    for (const s of [c.s1, c.s2]) {
      if (removed.has(s.e.id)) continue;
      removed.set(s.e.id, s.e);
      if (s.e.type === 'polyline') {
        const used = new Set([c.s1, c.s2].filter((x) => x.e.id === s.e.id).map((x) => x.index));
        explode(s.e).forEach((p, i) => { if (!used.has(i)) added.push(p); });
      }
    }
    added.push(entityOn(c.s1.e, f, res.l1), entityOn(c.s2.e, f, res.l2), entityOn(c.s1.e, f, res.arc));
    ctx.run(new Batch('Fillet', [new RemoveEntities([...removed.values()]), new AddEntities(added)]));
    this.hover(ev);
  }

  contextButtons(): ToolButton[] {
    return [{ id: 'r', label: `R ${fmt(this.radius)}`, icon: 'circle', run: async () => {
      const v = await this.ctx.ui.askNumber('Fillet radius', this.radius, 'mm');
      if (v && v > 0) this.radius = v;
      this.ctx.ui.refreshContext();
    } }];
  }
}

// ── Extrude ──────────────────────────────────────────────────────

/** Tap a profile and drag along its normal to extrude it (tap only: type a depth). */
export class ExtrudeTool implements Tool {
  readonly id = 'extrude';
  readonly name = 'Extrude';
  private drag: { e: Entity; startPx: Vec2; anchor: Vec3; n: Vec3; t0: number; base: number; depth: number } | null = null;
  constructor(private ctx: ToolContext) {}
  hint() { return 'Tap a shape and drag to extrude it · tap without dragging to type the depth'; }
  activate() {}
  deactivate() { this.cancel(); }
  cancel() { this.drag = null; this.ctx.view.clearPreview(); this.ctx.overlay.clear(); this.ctx.view.setHighlight(new Map()); }
  private target(px: Vec2) { return this.ctx.view.pick(px, 14, canExtrude); }
  hover(e: PenEvent) {
    const t = this.target(e.px);
    this.ctx.view.setHighlight(t ? new Map([[t.id, '#2563eb']]) : new Map());
  }
  /** Parameter along the normal line through `p` closest to the pen ray. */
  private param(px: Vec2, p: Vec3, n: Vec3): number | null {
    const r = this.ctx.vp.ray(px);
    const w = sub3(p, r.origin);
    const b = dot3(n, r.dir);
    const den = 1 - b * b;
    if (den < 0.02) return null;
    return (b * dot3(w, r.dir) - dot3(w, n)) / den;
  }
  down(ev: PenEvent) {
    const e = this.target(ev.px);
    if (!e) return;
    const r = this.ctx.vp.ray(ev.px);
    const n = norm3(frameNormal(e.plane));
    const anchor = rayPlane(e.plane, r.origin, r.dir) ?? e.plane.origin;
    this.drag = { e, startPx: ev.px, anchor, n, t0: this.param(ev.px, anchor, n) ?? 0, base: e.extrude ?? 0, depth: e.extrude ?? 0 };
  }
  move(ev: PenEvent) {
    const d = this.drag;
    if (!d) { this.hover(ev); return; }
    if (dist2(ev.px, d.startPx) < 8) return;
    const t = this.param(ev.px, d.anchor, d.n);
    let depth = t === null ? d.base - (ev.px[1] - d.startPx[1]) * this.ctx.vp.unitsPerPx(d.anchor) : d.base + (t - d.t0);
    const k = this.ctx.snapSuspended() ? null : this.ctx.snap.pick3D(ev.px, 12);
    if (k && k.id !== d.e.id) depth = planeDistance(d.e.plane, k.p);
    else if (!this.ctx.snapSuspended()) {
      const g = this.ctx.doc.settings.gridStep;
      depth = Math.round(depth / g) * g;
    }
    d.depth = depth;
    this.ctx.view.setPreviewEntities([{ ...d.e, extrude: depth || undefined }]);
    this.ctx.overlay.set({
      marker: k ? { at: k.p, kind: k.kind } : null,
      labels: [{ at: d.anchor, text: `Extrude ${fmt(depth)}`, strong: true }],
    });
  }
  up(ev: PenEvent) {
    const d = this.drag;
    this.drag = null;
    this.ctx.view.clearPreview();
    this.ctx.overlay.clear();
    if (!d) return;
    const ctx = this.ctx;
    if (dist2(ev.px, d.startPx) < 8) {
      void ctx.ui.askNumber('Extrude by', d.e.extrude ?? ctx.doc.settings.gridStep * 2, 'mm').then((v) => {
        if (v == null) return;
        const next = { ...d.e, extrude: v === 0 ? undefined : v };
        ctx.run(new ReplaceEntities([d.e], [next]));
        ctx.ui.chip(describe(next), [], 2500);
      });
      return;
    }
    const next = { ...d.e, extrude: d.depth === 0 ? undefined : d.depth };
    ctx.run(new ReplaceEntities([d.e], [next]));
    ctx.ui.chip(describe(next), [], 2500);
  }
}

// ── Dimensions ───────────────────────────────────────────────────

/**
 * Tap two points then place the dimension line (linear), or tap a circle /
 * arc and place the leader (radial).
 */
export class DimensionTool implements Tool {
  readonly id = 'dimension';
  readonly name = 'Dimension';
  private a: Vec3 | null = null;
  private b: Vec3 | null = null;
  private radial: Entity | null = null;
  constructor(private ctx: ToolContext) {}
  hint() {
    if (this.radial) return 'Tap to place the radius/diameter label';
    if (this.b) return 'Tap to place the dimension line';
    if (this.a) return 'Tap the second point';
    return 'Tap two points, or tap a circle or arc';
  }
  activate() {}
  deactivate() { this.cancel(); }
  cancel() {
    this.a = this.b = null;
    this.radial = null;
    this.ctx.view.clearPreview();
    this.ctx.overlay.clear();
    this.ctx.ui.refreshContext();
  }

  private preview(px: Vec2): Entity | null {
    const ctx = this.ctx;
    const style = { ...ctx.style(), kind: 'solid' as const };
    if (this.radial && (this.radial.type === 'circle' || this.radial.type === 'arc')) {
      const e = this.radial;
      const r = ctx.vp.ray(px);
      const hit = rayPlane(e.plane, r.origin, r.dir);
      if (!hit) return null;
      const q = to2D(e.plane, hit);
      return { id: 'preview', layerId: ctx.doc.activeLayerId, style, plane: e.plane, type: 'dimRadial', c: e.c, r: e.r, angle: Math.atan2(q[1] - e.c[1], q[0] - e.c[0]), diameter: e.type === 'circle' };
    }
    if (this.a && this.b) {
      const f = planeForPoints(ctx.doc.activePlane, this.a, this.b);
      const r = ctx.vp.ray(px);
      const hit = rayPlane(f, r.origin, r.dir);
      if (!hit) return null;
      const q = to2D(f, hit);
      const B = to2D(f, this.b);
      // Frame x runs a→b, so the signed offset is simply the v coordinate.
      return { id: 'preview', layerId: ctx.doc.activeLayerId, style, plane: f, type: 'dimLinear', a: [0, 0], b: B, off: q[1] };
    }
    return null;
  }

  hover(ev: PenEvent) {
    const ctx = this.ctx;
    const d = this.preview(ev.px);
    if (d) { ctx.view.setPreviewEntities([d]); ctx.overlay.set({ dots: [this.a, this.b].filter(Boolean) as Vec3[] }); return; }
    const p = pickPoint(ctx, ev.px);
    ctx.overlay.set({
      marker: p && p.kind !== 'free' ? { at: p.p, kind: p.kind } : null,
      dots: this.a ? [this.a] : [],
      guides: this.a && p ? [{ a: this.a, b: p.p }] : [],
      labels: this.a && p ? [{ at: p.p, text: fmt(Math.hypot(...sub3(p.p, this.a))), strong: true }] : [],
    });
  }
  down() {}
  move(ev: PenEvent) { this.hover(ev); }
  up(ev: PenEvent) {
    const ctx = this.ctx;
    const d = this.preview(ev.px);
    if (d) {
      const { id: _id, ...rest } = d;
      ctx.run(new AddEntities([{ ...rest, id: newId() } as Entity]));
      this.cancel();
      return;
    }
    if (!this.a) {
      // A circle/arc tapped on its rim (or a quadrant) gets a radial dimension.
      const k = ctx.snap.pick3D(ev.px, 14);
      const c = ctx.view.pick(ev.px, 12, (e) => e.type === 'circle' || e.type === 'arc');
      if (c && (!k || (k.id === c.id && (k.kind === 'quadrant' || (!!c.extrude && k.kind === 'endpoint'))))) {
        this.radial = c; ctx.ui.refreshContext(); this.hover(ev); return;
      }
      const p = pickPoint(ctx, ev.px);
      if (p) this.a = p.p;
    } else {
      const p = pickPoint(ctx, ev.px);
      if (p && Math.hypot(...sub3(p.p, this.a)) > 1e-6) this.b = p.p;
    }
    ctx.ui.refreshContext();
    this.hover(ev);
  }
}

function segScreenDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

