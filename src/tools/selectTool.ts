import { dist2, sub3, scale3, dist3, fromAngle, add2, sub2, angle2, dot2, norm2, perp2, type Vec2, type Vec3 } from '../geom/vec';
import { to3D, to2D, frameNormal, projectToPlane, rayPlane, coplanar } from '../geom/frame';
import { arcSweep, arcFrom3Points } from '../geom/curves';
import { translateEntity, rotateEntity, mirrorEntity } from '../geom/entities';
import { featuresFromCurves, isProfileCurve, cloneWithIds, withSources, flipExtent, describeExtrusion } from '../geom/features';
import { AddEntities, RemoveEntities, ReplaceEntities } from '../commands/commands';
import { newId, isDimension, type Entity, type ExtrusionEntity, type Extent } from '../model/types';
import { pickPoint, segmentUnder, mirrorPlaneFromSegment } from './pick';
import { describe, editSize, hasEditableSize } from './edit';
import { fmt, type PenEvent, type Tool, type ToolButton, type ToolContext } from './tool';

type Mode = 'idle' | 'mirror' | 'array1' | 'array2' | 'polar' | 'rotate';

interface Handle { p: Vec2; apply: (e: Entity, q: Vec2) => Entity }

/** Draggable points of a single selected entity, in its own plane coordinates. */
function handles(e: Entity): Handle[] {
  switch (e.type) {
    case 'line':
      return [
        { p: e.a, apply: (x, q) => ({ ...x, a: q }) as Entity },
        { p: e.b, apply: (x, q) => ({ ...x, b: q }) as Entity },
      ];
    case 'polyline':
    case 'spline':
      return e.pts.map((p, i) => ({ p, apply: (x, q) => ({ ...x, pts: (x as typeof e).pts.map((o, j) => (j === i ? q : o)) }) as Entity }));
    case 'circle':
      return [
        { p: e.c, apply: (x, q) => ({ ...x, c: q }) as Entity },
        { p: add2(e.c, [e.r, 0]), apply: (x, q) => ({ ...x, r: Math.max(0.1, dist2((x as typeof e).c, q)) }) as Entity },
      ];
    case 'arc': {
      const sweep = arcSweep(e.start, e.end);
      const pa = add2(e.c, fromAngle(e.start, e.r));
      const pb = add2(e.c, fromAngle(e.end, e.r));
      const pm = add2(e.c, fromAngle(e.start + sweep / 2, e.r));
      const refit = (a: Vec2, m: Vec2, b: Vec2, x: Entity) => {
        const f = arcFrom3Points(a, m, b);
        return f ? ({ ...x, ...f } as Entity) : x;
      };
      return [
        { p: pa, apply: (x, q) => refit(q, pm, pb, x) },
        { p: pb, apply: (x, q) => refit(pa, pm, q, x) },
        { p: pm, apply: (x, q) => refit(pa, q, pb, x) },
        { p: e.c, apply: (x, q) => ({ ...x, c: q }) as Entity },
      ];
    }
    case 'dimLinear': {
      const n = perp2(norm2(sub2(e.b, e.a)));
      const mid: Vec2 = [(e.a[0] + e.b[0]) / 2 + n[0] * e.off, (e.a[1] + e.b[1]) / 2 + n[1] * e.off];
      return [{ p: mid, apply: (x, q) => ({ ...x, off: dot2(sub2(q, e.a), n) }) as Entity }];
    }
    case 'dimRadial':
      return [{ p: add2(e.c, fromAngle(e.angle, e.r * 1.35 + 4)), apply: (x, q) => ({ ...x, angle: angle2(sub2(q, e.c)) }) as Entity }];
    default:
      return [];
  }
}

/**
 * Select and edit: tap to add/remove, drag on empty space to lasso, drag a
 * selected line to move, drag a handle to reshape. Context actions: size,
 * copy, mirror, array, rotate, line style, extrude, delete.
 */
export class SelectTool implements Tool {
  readonly id = 'select';
  readonly name = 'Select';
  readonly selection = new Set<string>();
  private mode: Mode = 'idle';
  private active = false;
  private keepOriginal = true;
  private arrayStart: Vec3 | null = null;
  private drag:
    | { kind: 'lasso'; pts: Vec2[] }
    | { kind: 'move'; startPx: Vec2; grab: Vec3; ents: Entity[]; delta: Vec3; tapped: Entity }
    | { kind: 'handle'; e: Entity; h: Handle; cur: Entity }
    | { kind: 'tap'; startPx: Vec2 }
    | null = null;

  constructor(private ctx: ToolContext) {
    ctx.doc.subscribe((c) => {
      if (c.type === 'entities' || c.type === 'reset') {
        for (const id of [...this.selection]) if (!ctx.doc.entities.has(id)) this.selection.delete(id);
        if (this.active) this.showSelection();
      }
    });
  }

  hint() {
    switch (this.mode) {
      case 'mirror': return 'Tap a line to mirror across · or mirror across the work plane';
      case 'array1': return 'Tap the start of the array step';
      case 'array2': return 'Tap the end of the array step';
      case 'polar': return 'Tap the center of the circular array';
      case 'rotate': return 'Tap the pivot point';
    }
    return this.selection.size
      ? `${this.selection.size} selected · drag to move · drag a dot to reshape`
      : 'Tap lines to select · drag on empty space to lasso';
  }

  activate() { this.active = true; this.showSelection(); }
  deactivate() {
    this.active = false;
    this.mode = 'idle';
    this.drag = null;
    this.ctx.view.clearPreview();
    this.ctx.view.setHighlight(new Map());
    this.ctx.overlay.clear();
  }
  cancel() {
    if (this.mode !== 'idle') { this.mode = 'idle'; this.ctx.ui.refreshContext(); }
    else this.selection.clear();
    this.drag = null;
    this.ctx.view.clearPreview();
    this.showSelection();
    this.ctx.ui.refreshContext();
  }

  private selected(): Entity[] {
    return [...this.selection].map((id) => this.ctx.doc.entities.get(id)).filter(Boolean) as Entity[];
  }

  private single(): Entity | null {
    const s = this.selected();
    return s.length === 1 ? s[0] : null;
  }

  private showSelection(extraDots: Vec3[] = []) {
    this.ctx.view.setHighlight(new Map([...this.selection].map((id) => [id, '#2563eb'])));
    const e = this.single();
    const dots = e ? handles(e).map((h) => to3D(e.plane, h.p)) : [];
    this.ctx.overlay.set({ dots: [...dots, ...extraDots] });
  }

  hover(ev: PenEvent) {
    if (this.mode !== 'idle') {
      if (this.mode === 'mirror') {
        const e = this.ctx.view.pick(ev.px, 14, (x) => x.type === 'line' || x.type === 'polyline');
        this.ctx.view.setHighlight(new Map([...[...this.selection].map((id) => [id, '#2563eb'] as [string, string]), ...(e ? [[e.id, '#db2777'] as [string, string]] : [])]));
        return;
      }
      const p = pickPoint(this.ctx, ev.px);
      this.ctx.overlay.set({ marker: p && p.kind !== 'free' ? { at: p.p, kind: p.kind } : null, dots: this.arrayStart ? [this.arrayStart] : [] });
      return;
    }
    this.showSelection();
  }

  down(ev: PenEvent) {
    if (this.mode !== 'idle') { this.drag = { kind: 'tap', startPx: ev.px }; return; }
    // Handle of a single selected entity?
    const one = this.single();
    if (one) {
      let best: Handle | null = null;
      let bd = 18;
      for (const h of handles(one)) {
        const s = this.ctx.vp.project(to3D(one.plane, h.p));
        const d = s ? dist2(s, ev.px) : Infinity;
        if (d < bd) { bd = d; best = h; }
      }
      // Another shape closer to the pen than the handle wins.
      const other = best ? this.ctx.view.pick(ev.px, Math.max(bd - 1, 0.5), (x) => x.id !== one.id) : null;
      if (best && !other) { this.drag = { kind: 'handle', e: one, h: best, cur: one }; return; }
    }
    const hit = this.ctx.view.pick(ev.px, 14) ?? this.featureUnder(ev.px);
    if (hit) {
      const k = this.ctx.snap.pick3D(ev.px, 14);
      const raw = this.ctx.hit(ev.px);
      const grab = projectToPlane(this.ctx.doc.activePlane, k ? k.p : raw ? raw.p3 : this.ctx.doc.activePlane.origin);
      const ents = withSources(this.selection.has(hit.id) ? this.selected() : [...this.selected(), hit], this.ctx.doc.entities);
      this.drag = { kind: 'move', startPx: ev.px, grab, ents, delta: [0, 0, 0], tapped: hit };
      return;
    }
    this.drag = { kind: 'lasso', pts: [ev.px] };
  }

  move(ev: PenEvent) {
    const d = this.drag;
    if (!d) return;
    if (d.kind === 'lasso') {
      d.pts.push(...ev.samples, ev.px);
      this.ctx.overlay.set({ lasso: d.pts });
    } else if (d.kind === 'move') {
      if (dist2(ev.px, d.startPx) < 8) return;
      const s = this.ctx.snapAt(ev.px, { exclude: new Set(d.ents.map((e) => e.id)) });
      if (!s) return;
      d.delta = sub3(s.p3, d.grab);
      this.ctx.view.setPreviewEntities(d.ents.map((e) => translateEntity(e, d.delta)));
      this.ctx.overlay.set({
        marker: s.res.kind !== 'free' ? { at: s.p3, kind: s.res.kind } : null, guides: [...s.res.guides, { a: d.grab, b: s.p3 }],
        labels: [{ at: s.p3, text: `Move ${fmt(dist3(d.grab, s.p3))}`, strong: true }],
      });
    } else if (d.kind === 'handle') {
      const q = this.handlePoint(d.e, ev.px);
      if (!q) return;
      d.cur = d.h.apply(d.e, q.p);
      this.ctx.view.setPreviewEntities([d.cur]);
      this.ctx.overlay.set({ marker: q.kind !== 'free' ? { at: to3D(d.e.plane, q.p), kind: q.kind as never } : null, labels: [{ at: to3D(d.e.plane, q.p), text: describe(d.cur), strong: true }] });
    }
  }

  /** Pen position on the entity's own plane, snapped where possible. */
  private handlePoint(e: Entity, px: Vec2): { p: Vec2; kind: string } | null {
    const ex = new Set([e.id]);
    if (coplanar(e.plane, this.ctx.doc.activePlane)) {
      const s = this.ctx.snapAt(px, { exclude: ex });
      return s ? { p: to2D(e.plane, s.p3), kind: s.res.kind } : null;
    }
    const k = this.ctx.snapSuspended() ? null : this.ctx.snap.pick3D(px, 14);
    if (k && k.id !== e.id) return { p: to2D(e.plane, k.p), kind: k.kind };
    const r = this.ctx.vp.ray(px);
    const p3 = rayPlane(e.plane, r.origin, r.dir);
    return p3 ? { p: to2D(e.plane, p3), kind: 'free' } : null;
  }

  up(ev: PenEvent) {
    const d = this.drag;
    this.drag = null;
    this.ctx.view.clearPreview();
    if (!d) return;
    if (d.kind === 'tap') { if (dist2(ev.px, d.startPx) < 12) this.modeTap(ev.px); return; }
    if (d.kind === 'lasso') {
      if (d.pts.length > 4 && polyLen(d.pts) > 30) {
        for (const e of this.ctx.view.inside(d.pts)) this.selection.add(e.id);
      } else {
        this.selection.clear();
      }
      this.afterSelectionChange();
      return;
    }
    if (d.kind === 'move') {
      if (dist2(ev.px, d.startPx) < 8 || Math.hypot(...d.delta) < 1e-9) {
        // A tap: toggle selection.
        if (this.selection.has(d.tapped.id)) this.selection.delete(d.tapped.id);
        else this.selection.add(d.tapped.id);
        this.afterSelectionChange();
        return;
      }
      for (const e of d.ents) this.selection.add(e.id);
      this.ctx.run(new ReplaceEntities(d.ents, d.ents.map((e) => translateEntity(e, d.delta))));
      this.afterSelectionChange();
      return;
    }
    if (d.kind === 'handle') {
      if (d.cur !== d.e) this.ctx.run(new ReplaceEntities([d.e], [d.cur]));
      this.afterSelectionChange();
    }
  }

  private afterSelectionChange() {
    this.showSelection();
    this.ctx.ui.refreshContext();
    const s = this.selected();
    if (s.length === 1) this.ctx.ui.chip(describe(s[0]), [], 2500);
    else this.ctx.ui.hideChip();
  }

  // ── Modes that pick something after an action button ────────

  private modeTap(px: Vec2) {
    const ctx = this.ctx;
    const sel = withSources(this.selected(), ctx.doc.entities);
    if (this.mode === 'mirror') {
      const e = ctx.view.pick(px, 14, (x) => x.type === 'line' || x.type === 'polyline');
      const seg = e ? segmentUnder(ctx, e, px) : null;
      if (!seg) { ctx.ui.toast('Tap a straight line to mirror across'); return; }
      const m = mirrorPlaneFromSegment(seg);
      this.applyMirror(sel, m.p, m.n);
      return;
    }
    const p = pickPoint(ctx, px);
    if (!p) return;
    if (this.mode === 'array1') {
      this.arrayStart = p.p;
      this.mode = 'array2';
      ctx.ui.refreshContext();
      this.showSelection([p.p]);
      return;
    }
    if (this.mode === 'array2' && this.arrayStart) {
      const step = sub3(p.p, this.arrayStart);
      this.arrayStart = null;
      this.mode = 'idle';
      void ctx.ui.askNumber('Number of copies', 3, '×').then((n) => {
        if (!n || n < 1) return;
        const copies: Entity[] = [];
        for (let i = 1; i <= Math.round(n); i++) copies.push(...cloneWithIds(sel.map((e) => translateEntity(e, scale3(step, i))), newId));
        ctx.run(new AddEntities(copies));
        ctx.ui.toast(Math.round(n) === 1 ? '1 copy added' : `${Math.round(n)} copies added`);
      });
      ctx.ui.refreshContext();
      return;
    }
    if (this.mode === 'polar') {
      this.mode = 'idle';
      const axis = frameNormal(ctx.doc.activePlane);
      void ctx.ui.askNumber('Total number of items around the circle', 6, '×').then((n) => {
        if (!n || n < 2) return;
        const N = Math.round(n);
        const copies: Entity[] = [];
        for (let i = 1; i < N; i++) copies.push(...cloneWithIds(sel.map((e) => rotateEntity(e, p.p, axis, (i * 2 * Math.PI) / N)), newId));
        ctx.run(new AddEntities(copies));
        ctx.ui.toast(`Circular array of ${N}`);
      });
      ctx.ui.refreshContext();
      return;
    }
    if (this.mode === 'rotate') {
      this.mode = 'idle';
      const axis = frameNormal(ctx.doc.activePlane);
      void ctx.ui.askNumber('Rotate by (counter-clockwise)', 90, '°').then((deg) => {
        if (deg == null || deg === 0) return;
        ctx.run(new ReplaceEntities(sel, sel.map((e) => rotateEntity(e, p.p, axis, (deg * Math.PI) / 180))));
      });
      ctx.ui.refreshContext();
    }
  }

  /** The newest feature owning the solid face under the pen. */
  private featureUnder(px: Vec2): Entity | null {
    const fh = this.ctx.solid.pickFace(px);
    const owners = fh?.face.owners ?? [];
    for (let i = owners.length - 1; i >= 0; i--) {
      const e = this.ctx.doc.entities.get(owners[i]);
      if (e && this.ctx.doc.isVisible(e)) return e;
    }
    return null;
  }

  private featureActions(f: ExtrusionEntity): ToolButton[] {
    const ctx = this.ctx;
    const change = (fn: (x: ExtrusionEntity) => ExtrusionEntity) => {
      const cur = ctx.doc.entities.get(f.id);
      if (!cur || cur.type !== 'extrusion') return;
      const next = fn(cur);
      ctx.run(new ReplaceEntities([cur], [next]));
      ctx.ui.chip(describeExtrusion(next), [], 2500);
    };
    const x = f.extent;
    const out: ToolButton[] = [
      { id: 'flip', label: 'Flip', icon: 'flip', run: () => change((e) => ({ ...e, extent: flipExtent(e.extent) })) },
    ];
    if (f.closed) out.push({ id: 'op', label: f.op === 'cut' ? 'Make add' : 'Make cut', icon: 'cut', run: () => change((e) => ({ ...e, op: e.op === 'cut' ? 'add' : 'cut', extent: flipExtent(e.extent) })) });
    out.push(x.type === 'symmetric'
      ? { id: 'sym', label: 'One side', icon: 'symmetric', run: () => change((e) => ({ ...e, extent: { type: 'depth', d: e.extent.type === 'symmetric' ? e.extent.d : 10 } })) }
      : { id: 'sym', label: 'Symmetric', icon: 'symmetric', run: () => change((e) => ({ ...e, extent: { type: 'symmetric', d: e.extent.type === 'depth' ? Math.abs(e.extent.d) : 20 } })) });
    if (f.closed && x.type !== 'throughAll') out.push({ id: 'through', label: 'Through all', icon: 'through', run: () => change((e) => ({ ...e, extent: { type: 'throughAll', dir: e.extent.type === 'depth' && e.extent.d < 0 ? -1 : 1 } as Extent })) });
    if (f.sources.length) out.push({ id: 'profile', label: 'Edit profile', icon: 'pencil', run: () => {
      ctx.view.reveal(f.sources);
      this.selection.clear();
      for (const s of f.sources) if (ctx.doc.entities.has(s)) this.selection.add(s);
      this.afterSelectionChange();
      ctx.ui.toast('Profile shown · reshape it and the solid follows');
    } });
    return out;
  }

  private applyMirror(sel: Entity[], p: Vec3, n: Vec3) {
    const mirrored = sel.map((e) => mirrorEntity(e, p, n));
    if (this.keepOriginal) {
      const copies = cloneWithIds(mirrored, newId);
      this.ctx.run(new AddEntities(copies));
    } else {
      this.ctx.run(new ReplaceEntities(sel, mirrored));
    }
    this.mode = 'idle';
    this.ctx.ui.refreshContext();
    this.ctx.ui.toast('Mirrored');
  }

  // ── Context bar ────────────────────────────────────────────

  contextButtons(): ToolButton[] {
    const ctx = this.ctx;
    const sel = this.selected();
    if (this.mode !== 'idle') {
      const out: ToolButton[] = [];
      if (this.mode === 'mirror') {
        out.push(
          { id: 'mplane', label: 'Across work plane', icon: 'plane', run: () => { const f = ctx.doc.activePlane; this.applyMirror(sel, f.origin, frameNormal(f)); } },
          { id: 'keep', label: this.keepOriginal ? 'Keep original' : 'Replace original', icon: 'check', active: this.keepOriginal, run: () => { this.keepOriginal = !this.keepOriginal; } },
        );
      }
      out.push({ id: 'cancel', label: 'Cancel', icon: 'x', run: () => { this.mode = 'idle'; this.arrayStart = null; this.showSelection(); } });
      return out;
    }
    if (!sel.length) {
      return [{ id: 'all', label: 'Select all', icon: 'check', run: () => { for (const e of ctx.doc.visibleEntities()) this.selection.add(e.id); this.afterSelectionChange(); } }];
    }
    const out: ToolButton[] = [];
    const one = this.single();
    if (one && hasEditableSize(one)) out.push({ id: 'size', label: 'Size', icon: 'measure', run: () => { void editSize(ctx, one); } });
    out.push(
      { id: 'copy', label: 'Copy', icon: 'copy', run: () => {
        // Copies offset by two grid steps along the plane's u axis; drag to place.
        const off = scale3(ctx.doc.activePlane.x, ctx.doc.settings.gridStep * 2);
        const picked = new Set(sel.map((e) => e.id));
        const copies = cloneWithIds(withSources(sel, ctx.doc.entities).map((e) => translateEntity(e, off)), newId);
        ctx.run(new AddEntities(copies));
        this.selection.clear();
        const all = withSources(sel, ctx.doc.entities);
        copies.forEach((c, i) => { if (picked.has(all[i].id)) this.selection.add(c.id); });
        this.afterSelectionChange();
        ctx.ui.toast('Copied · drag to place');
      } },
      { id: 'mirror', label: 'Mirror', icon: 'mirror', run: () => { this.mode = 'mirror'; } },
      { id: 'array', label: 'Array', icon: 'array', run: () => { this.mode = 'array1'; } },
      { id: 'polar', label: 'Circular', icon: 'polar', run: () => { this.mode = 'polar'; } },
      { id: 'rotate', label: 'Rotate', icon: 'rotate', run: () => { this.mode = 'rotate'; } },
    );
    const geo = sel.filter((e) => !isDimension(e));
    if (geo.length) {
      const allConstr = geo.every((e) => e.style.kind === 'construction');
      out.push({ id: 'style', label: allConstr ? 'Solid' : 'Construction', icon: 'dashed', run: () => {
        ctx.run(new ReplaceEntities(geo, geo.map((e) => ({ ...e, style: { ...e.style, kind: allConstr ? 'solid' : 'construction' } }) as Entity)));
      } });
      out.push({ id: 'apply', label: 'Apply style', icon: 'palette', run: () => {
        ctx.run(new ReplaceEntities(geo, geo.map((e) => ({ ...e, style: ctx.style() }) as Entity)));
      } });
    }
    const feats = sel.filter((e): e is ExtrusionEntity => e.type === 'extrusion');
    if (feats.length === 1 && sel.length === 1) out.push(...this.featureActions(feats[0]));
    const ext = sel.filter(isProfileCurve);
    if (ext.length && !feats.length) {
      out.push({ id: 'extrude', label: 'Extrude', icon: 'extrude', run: async () => {
        const r = await ctx.ui.askNumberWith('Extrude by', ctx.doc.settings.gridStep * 2, 'mm', [
          { key: 'mode', options: [['one', 'One side'], ['symmetric', 'Symmetric']], value: 'one' },
        ]);
        if (!r || r.value === 0) return;
        const extent: Extent = r.choices.mode === 'symmetric' ? { type: 'symmetric', d: Math.abs(r.value) } : { type: 'depth', d: r.value };
        const made = featuresFromCurves(ext, (plane) => ({ id: newId(), layerId: ctx.doc.activeLayerId, style: ctx.style(), plane }), extent);
        if (!made.length) { ctx.ui.toast('Nothing to extrude'); return; }
        ctx.run(new AddEntities(made));
        this.selection.clear();
        made.forEach((f) => this.selection.add(f.id));
        this.afterSelectionChange();
      } });
    }
    out.push(
      { id: 'delete', label: 'Delete', icon: 'trash', run: () => { ctx.run(new RemoveEntities(sel)); this.selection.clear(); this.afterSelectionChange(); } },
      { id: 'clear', label: '', icon: 'x', run: () => { this.selection.clear(); this.afterSelectionChange(); } },
    );
    return out;
  }

  /** Select specific entities (e.g. from other tools). */
  select(ids: string[]) {
    this.selection.clear();
    for (const id of ids) this.selection.add(id);
    this.afterSelectionChange();
  }
}

function polyLen(pts: Vec2[]): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += dist2(pts[i - 1], pts[i]);
  return l;
}

