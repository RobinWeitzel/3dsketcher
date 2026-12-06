import { dist2, sub3, add3, scale3, dot3, type Vec2, type Vec3 } from '../geom/vec';
import { Frame, frameNormal, rayPlane, to2D, to3D, coplanar, offsetFrame, flipFrame, cloneFrame } from '../geom/frame';
import { findRegions, regionAt, type Region } from '../geom/regions';
import {
  regionInputs, isProfileCurve, featureFromRegion, featureFromLoops, surfaceFromCurve,
  featureRange, farEnd, flipExtent, describeExtrusion,
} from '../geom/features';
import { frameOnFace, type Face } from '../geom/faces';
import { appendPrism, emptyMesh } from '../geom/solid';
import { AddEntities, ReplaceEntities, SetPlane } from '../commands/commands';
import { newId, type Entity, type ExtrusionEntity, type Extent, type ProfileLoop } from '../model/types';
import { fmt, type ChoiceRow, type PenEvent, type Tool, type ToolContext } from './tool';

/** What a press grabs. */
type Target =
  /** A closed area of sketch curves; `onFace` if it lies on a face of a solid. */
  | { kind: 'region'; plane: Frame; region: Region; hit: Vec3; onFace: Face | null }
  /** A flat face of the solid; `cap` if it is the far end of an extrusion (pulling it edits that extrusion). */
  | { kind: 'face'; face: Face; hit: Vec3; cap: ExtrusionEntity | null }
  /** An open curve, extruded into a thin wall. */
  | { kind: 'curve'; e: Entity; hit: Vec3 };

type Reason = 'point' | 'face' | 'grid' | 'through' | 'free';

interface Drag {
  t: Target;
  startPx: Vec2;
  anchor: Vec3;
  /** Pulling along +n means "out" (add / longer). */
  n: Vec3;
  t0: number;
  value: number;
  reason: Reason;
  moved: boolean;
}

const REASON_TEXT: Record<Reason, string> = { point: ' · to point', face: ' · to face', grid: '', through: '', free: '' };

/**
 * Push/pull. Press inside a closed area, on a face of a solid, or on an open
 * curve, and drag. Pulling out adds material, pushing into a solid cuts;
 * pushing past its far side snaps to "through all". Pulling the end face of
 * an extrusion changes that extrusion's depth. Tap instead of dragging to
 * type the depth, with Add/Cut and One side/Symmetric/Through all options.
 */
export class ExtrudeTool implements Tool {
  readonly id = 'extrude';
  readonly name = 'Extrude';
  private drag: Drag | null = null;
  private lastDepth = 20;
  private cache: { groups: { plane: Frame; regions: Region[] }[] } | null = null;

  constructor(private ctx: ToolContext) {
    ctx.doc.subscribe((c) => { if (c.type !== 'plane' && c.type !== 'settings') this.cache = null; });
  }

  hint() { return 'Press inside a shape or on a face and drag · out adds, in cuts · tap to type the depth'; }
  activate() {}
  deactivate() { this.cancel(); }
  cancel() {
    this.drag = null;
    this.ctx.solid.setGhost(null);
    this.ctx.overlay.clear();
    this.ctx.view.setHighlight(new Map());
  }

  // ── Targets ───────────────────────────────────────────────

  private groups() {
    if (this.cache) return this.cache.groups;
    const groups: { plane: Frame; ents: Entity[] }[] = [];
    for (const e of this.ctx.doc.visibleEntities()) {
      if (!isProfileCurve(e) || this.ctx.view.isConsumed(e.id)) continue;
      const g = groups.find((x) => coplanar(x.plane, e.plane));
      if (g) g.ents.push(e); else groups.push({ plane: e.plane, ents: [e] });
    }
    const out = groups.map((g) => ({ plane: g.plane, regions: findRegions(regionInputs(g.ents, g.plane)) })).filter((g) => g.regions.length);
    this.cache = { groups: out };
    return out;
  }

  private target(px: Vec2): Target | null {
    const ctx = this.ctx;
    const r = ctx.vp.ray(px);
    // Open curves first (they are thin and hard to hit otherwise).
    const curve = ctx.view.pick(px, 9, (e) => isProfileCurve(e) && !ctx.view.isConsumed(e.id) && !isClosedCurve(e));
    if (curve) {
      const hit = rayPlane(curve.plane, r.origin, r.dir);
      if (hit) return { kind: 'curve', e: curve, hit };
    }
    const fh = ctx.solid.pickFace(px);
    let best: Target | null = null;
    let bt = Infinity;
    for (const g of this.groups()) {
      const hit = rayPlane(g.plane, r.origin, r.dir);
      if (!hit) continue;
      const t = dot3(sub3(hit, r.origin), r.dir);
      const reg = regionAt(g.regions, to2D(g.plane, hit));
      if (!reg || t >= bt) continue;
      // A region behind a face of the solid is hidden; one lying on the face wins.
      if (fh && t > fh.t + 1e-3 * Math.max(1, fh.t)) continue;
      const onFace = fh && Math.abs(t - fh.t) <= 1e-3 * Math.max(1, fh.t) && fh.face.kind !== 'curved' && Math.abs(dot3(fh.face.normal, frameNormal(g.plane))) > 0.9999 ? fh.face : null;
      best = { kind: 'region', plane: g.plane, region: reg, hit, onFace };
      bt = t;
    }
    if (best) return best;
    if (fh && fh.face.kind !== 'curved' && fh.face.kind !== 'profile') {
      return { kind: 'face', face: fh.face, hit: fh.p, cap: this.capOf(fh.face) };
    }
    return null;
  }

  /** The extrusion whose far end is this face, if any. */
  private capOf(face: Face): ExtrusionEntity | null {
    const fr: Frame = { origin: face.outline[0], x: [1, 0, 0], y: [0, 1, 0] };
    for (const id of face.owners ?? []) {
      const f = this.ctx.doc.entities.get(id);
      if (!f || f.type !== 'extrusion' || f.extent.type === 'throughAll' || !f.closed) continue;
      const end = offsetFrame(f.plane, farEnd(f, this.ctx.solid.far));
      const n = frameNormal(end);
      if (Math.abs(dot3(n, face.normal)) < 0.9999) continue;
      if (Math.abs(dot3(sub3(fr.origin, end.origin), n)) > 1e-4) continue;
      return f;
    }
    return null;
  }

  /** Direction that counts as "out" for a target. */
  private outward(t: Target): Vec3 {
    if (t.kind === 'face') return t.face.normal;
    if (t.kind === 'region' && t.onFace) return t.onFace.normal;
    return frameNormal(t.kind === 'region' ? t.plane : t.e.plane);
  }

  /** Can this target cut (does it sit on a solid)? */
  private canCut(t: Target): boolean {
    return t.kind === 'face' || (t.kind === 'region' && !!t.onFace);
  }

  // ── Building the result ───────────────────────────────────

  private base(plane: Frame) {
    return { id: newId(), layerId: this.ctx.doc.activeLayerId, style: this.ctx.style(), plane: cloneFrame(plane) };
  }

  /**
   * The feature a drag/typed value would make (or the edited feature for a cap).
   * `value` is measured along the target's outward direction.
   */
  private build(t: Target, value: number, mode: 'one' | 'symmetric' | 'through', forceOp?: 'add' | 'cut'): ExtrusionEntity | null {
    if (Math.abs(value) < 1e-6 && mode !== 'through') return null;
    if (t.kind === 'face' && t.cap && !forceOp) return this.editCap(t.cap, t.face, value, mode);
    const out = this.outward(t);
    const op: 'add' | 'cut' = forceOp ?? (this.canCut(t) && value < 0 ? 'cut' : 'add');
    if (t.kind === 'curve') {
      const plane = t.e.plane;
      const s = Math.sign(dot3(out, frameNormal(plane))) || 1;
      return surfaceFromCurve(this.base(plane), t.e, this.extent(value * s, mode));
    }
    if (t.kind === 'region') {
      const s = Math.sign(dot3(out, frameNormal(t.plane))) || 1;
      return featureFromRegion(this.base(t.plane), t.region, op, this.extent(value * s, mode));
    }
    // A face of the solid becomes the profile of a new extrusion.
    const plane = frameOnFace(t.face, t.hit, this.ctx.vp.cameraPosition());
    const loops: ProfileLoop[] = [t.face.outline, ...(t.face.holes ?? [])].map((l) => ({ pts: l.map((p) => to2D(plane, p)) }));
    const s = Math.sign(dot3(out, frameNormal(plane))) || 1;
    return featureFromLoops(this.base(plane), loops, op, this.extent(value * s, mode));
  }

  private extent(d: number, mode: 'one' | 'symmetric' | 'through'): Extent {
    if (mode === 'through') return { type: 'throughAll', dir: d < 0 ? -1 : 1 };
    if (mode === 'symmetric') return { type: 'symmetric', d: Math.abs(d) };
    return { type: 'depth', d };
  }

  /** Move the end face of an extrusion by `delta` along the face's outward normal. */
  private editCap(f: ExtrusionEntity, _face: Face, delta: number, mode: 'one' | 'symmetric' | 'through'): ExtrusionEntity {
    const x = f.extent;
    if (mode === 'through') return { ...f, extent: { type: 'throughAll', dir: x.type === 'depth' ? (x.d < 0 ? -1 : 1) : 1 } };
    // Adds grow outward; for a cut the end face is the pocket floor, which faces back toward the opening.
    const grow = f.op === 'cut' ? -delta : delta;
    if (x.type === 'symmetric') return { ...f, extent: { type: 'symmetric', d: Math.max(0.1, x.d + 2 * grow) } };
    const d = x.type === 'depth' ? x.d : 0;
    const len = Math.max(0.1, Math.abs(d) + grow);
    return { ...f, extent: mode === 'symmetric' ? { type: 'symmetric', d: len } : { type: 'depth', d: (Math.sign(d) || 1) * len } };
  }

  private preview(f: ExtrusionEntity | null) {
    if (!f) { this.ctx.solid.setGhost(null); return; }
    const m = emptyMesh();
    appendPrism(m, f, ...featureRange(f, this.ctx.solid.far));
    this.ctx.solid.setGhost(m, f.op === 'cut' ? 'cut' : 'add');
  }

  // ── Hover ─────────────────────────────────────────────────

  hover(e: PenEvent) {
    const t = this.target(e.px);
    const ctx = this.ctx;
    ctx.view.setHighlight(t?.kind === 'curve' ? new Map([[t.e.id, '#2563eb']]) : new Map());
    if (!t) { ctx.overlay.clear(); return; }
    if (t.kind === 'region') {
      const P = (p: Vec2) => to3D(t.plane, p);
      ctx.overlay.set({ polys: [{ pts: t.region.outer.map(P), holes: t.region.holes.map((h) => h.map(P)), closed: true, cls: 'ghost' }] });
    } else if (t.kind === 'face') {
      ctx.overlay.set({
        polys: [{ pts: t.face.outline, holes: t.face.holes, closed: true, cls: 'ghost' }],
        labels: t.cap ? [{ at: t.hit, text: `Drag to change: ${describeExtrusion(t.cap)}` }] : [],
      });
    } else {
      ctx.overlay.clear();
    }
  }

  // ── Drag ──────────────────────────────────────────────────

  /** Parameter along the line (p, n) closest to the pen ray. */
  private param(px: Vec2, p: Vec3, n: Vec3): number | null {
    const r = this.ctx.vp.ray(px);
    const w = sub3(p, r.origin);
    const b = dot3(n, r.dir);
    const den = 1 - b * b;
    if (den < 0.02) return null;
    return (b * dot3(w, r.dir) - dot3(w, n)) / den;
  }

  down(ev: PenEvent) {
    const t = this.target(ev.px);
    if (!t) return;
    const n = this.outward(t);
    this.drag = { t, startPx: ev.px, anchor: t.hit, n, t0: this.param(ev.px, t.hit, n) ?? 0, value: 0, reason: 'free', moved: false };
  }

  move(ev: PenEvent) {
    const d = this.drag;
    if (!d) { this.hover(ev); return; }
    if (!d.moved && dist2(ev.px, d.startPx) < 8) return;
    d.moved = true;
    const ctx = this.ctx;
    const t = this.param(ev.px, d.anchor, d.n);
    let v = t === null ? -(ev.px[1] - d.startPx[1]) * ctx.vp.unitsPerPx(d.anchor) : t - d.t0;
    let reason: Reason = 'free';
    let marker: { at: Vec3; kind: never } | null = null;
    if (!ctx.snapSuspended()) {
      const k = ctx.snap.pick3D(ev.px, 12);
      const fh = k ? null : ctx.solid.pickFace(ev.px);
      if (k) { v = dot3(sub3(k.p, d.anchor), d.n); reason = 'point'; marker = { at: k.p, kind: k.kind as never }; }
      else if (fh && fh.face !== (d.t.kind === 'face' ? d.t.face : null) && Math.abs(dot3(fh.face.normal, d.n)) > 0.9999) {
        v = dot3(sub3(fh.face.outline[0], d.anchor), d.n); reason = 'face';
      } else {
        const g = ctx.doc.settings.gridStep;
        v = Math.round(v / g) * g;
        reason = 'grid';
      }
    }
    // Cuts pushed past the far side of the solid go through all.
    let mode: 'one' | 'through' = 'one';
    const cutting = this.canCut(d.t) && v < 0 && !(d.t.kind === 'face' && d.t.cap);
    if (cutting) {
      const ext = ctx.solid.extentAlong(d.n);
      if (ext) {
        const depthToBack = dot3(d.anchor, d.n) - ext[0];
        if (-v >= depthToBack - 1e-6) { mode = 'through'; reason = 'through'; v = -depthToBack; }
      }
    }
    d.value = v;
    d.reason = reason;
    const f = this.build(d.t, v, mode);
    this.preview(f);
    const label = f ? (mode === 'through' ? 'Cut through all' : `${f.op === 'cut' ? 'Cut' : d.t.kind === 'face' && d.t.cap ? 'Depth' : 'Extrude'} ${fmt(Math.abs(d.t.kind === 'face' && d.t.cap ? capDepth(f) : v))}${REASON_TEXT[reason]}`) : '';
    ctx.overlay.set({ marker, labels: f ? [{ at: add3(d.anchor, scale3(d.n, v)), text: label, strong: true }] : [] });
  }

  up(ev: PenEvent) {
    const d = this.drag;
    this.drag = null;
    this.ctx.solid.setGhost(null);
    this.ctx.overlay.clear();
    if (!d) return;
    if (!d.moved || dist2(ev.px, d.startPx) < 8) { void this.typed(d.t); return; }
    const through = d.reason === 'through';
    const f = this.build(d.t, d.value, through ? 'through' : 'one');
    if (f) this.commit(d.t, f);
  }

  private commit(t: Target, f: ExtrusionEntity) {
    const ctx = this.ctx;
    if (t.kind === 'face' && t.cap && f.id === t.cap.id) ctx.run(new ReplaceEntities([t.cap], [f]));
    else ctx.run(new AddEntities([f]));
    if (f.extent.type !== 'throughAll') this.lastDepth = Math.abs(f.extent.d);
    this.chip(f.id);
  }

  /** Tap: type the depth, with options. */
  private async typed(t: Target) {
    const ctx = this.ctx;
    const cap = t.kind === 'face' ? t.cap : null;
    const rows: ChoiceRow[] = [];
    const canCut = this.canCut(t) && !cap;
    if (canCut) rows.push({ key: 'op', options: [['add', 'Add'], ['cut', 'Cut']], value: 'add' });
    const curMode = cap ? (cap.extent.type === 'symmetric' ? 'symmetric' : cap.extent.type === 'throughAll' ? 'through' : 'one') : 'one';
    rows.push({ key: 'mode', options: t.kind === 'curve' ? [['one', 'One side'], ['symmetric', 'Symmetric']] : [['one', 'One side'], ['symmetric', 'Symmetric'], ['through', 'Through all']], value: curMode });
    const initial = cap ? (cap.extent.type === 'throughAll' ? this.lastDepth : Math.abs(cap.extent.d)) : this.lastDepth;
    const r = await ctx.ui.askNumberWith(cap ? 'Extrusion depth' : 'Extrude by', +initial.toFixed(3), 'mm', rows);
    if (!r || (r.value === 0 && r.choices.mode !== 'through')) return;
    const mode = r.choices.mode as 'one' | 'symmetric' | 'through';
    if (cap) {
      const sign = cap.extent.type === 'depth' ? Math.sign(cap.extent.d) || 1 : 1;
      const extent: Extent = mode === 'through' ? { type: 'throughAll', dir: sign > 0 ? 1 : -1 } : mode === 'symmetric' ? { type: 'symmetric', d: Math.abs(r.value) } : { type: 'depth', d: sign * Math.abs(r.value) };
      this.commit(t, { ...cap, extent });
      return;
    }
    const op = (r.choices.op as 'add' | 'cut' | undefined) ?? 'add';
    // Typed values are lengths: cuts go in, adds go out (negative flips).
    const value = op === 'cut' ? -r.value : r.value;
    const f = this.build(t, value, mode, op);
    if (f) this.commit(t, f);
  }

  // ── After a commit ────────────────────────────────────────

  private feature(id: string): ExtrusionEntity | null {
    const f = this.ctx.doc.entities.get(id);
    return f && f.type === 'extrusion' ? f : null;
  }

  private change(id: string, fn: (f: ExtrusionEntity) => ExtrusionEntity) {
    const f = this.feature(id);
    if (!f) return;
    this.ctx.run(new ReplaceEntities([f], [fn(f)]));
    this.chip(id);
  }

  private chip(id: string) {
    const f = this.feature(id);
    if (!f) return;
    const actions = [
      { label: 'Flip', run: () => this.change(id, (x) => ({ ...x, extent: flipExtent(x.extent) })) },
      f.extent.type === 'symmetric'
        ? { label: 'One side', run: () => this.change(id, (x) => ({ ...x, extent: { type: 'depth', d: x.extent.type === 'symmetric' ? x.extent.d : 10 } })) }
        : { label: 'Symmetric', run: () => this.change(id, (x) => ({ ...x, extent: { type: 'symmetric', d: x.extent.type === 'depth' ? Math.abs(x.extent.d) : this.lastDepth } })) },
    ];
    if (f.closed) actions.push({ label: f.op === 'cut' ? 'Make add' : 'Make cut', run: () => this.change(id, (x) => ({ ...x, op: x.op === 'cut' ? 'add' : 'cut', extent: flipExtent(x.extent) })) });
    if (f.extent.type !== 'throughAll') actions.push({ label: 'Draw on top', run: () => this.drawOnTop(id) });
    this.ctx.ui.chip(describeExtrusion(f), actions, 6000);
  }

  /** Put the work plane on the extrusion's end face, facing out of the solid. */
  private drawOnTop(id: string) {
    const f = this.feature(id);
    if (!f) return;
    this.ctx.ui.hideChip();
    this.ctx.run(new SetPlane(this.ctx.doc.activePlane, endFrame(f, this.ctx.solid.far)));
    this.ctx.ui.toast('Work plane on the end face');
  }
}

/** Frame on the far end of an extrusion, its normal pointing out of the material. */
export function endFrame(f: ExtrusionEntity, far: number): Frame {
  const z = farEnd(f, far);
  let fr = offsetFrame(f.plane, z);
  const first = f.loops[0]?.pts[0];
  if (first) fr = { ...fr, origin: to3D(fr, first) };
  const n = frameNormal(f.plane);
  const growth = scale3(n, Math.sign(z) || 1);
  const want = f.op === 'cut' ? scale3(growth, -1) : growth;
  return dot3(frameNormal(fr), want) < 0 ? flipFrame(fr) : fr;
}

function isClosedCurve(e: Entity): boolean {
  return e.type === 'circle' || ((e.type === 'polyline' || e.type === 'spline') && e.closed);
}

function capDepth(f: ExtrusionEntity): number {
  return f.extent.type === 'throughAll' ? 0 : Math.abs(f.extent.d);
}
