import { dist2, sub3, add3, scale3, dot3, cross3, norm3, len3, dist3, type Vec2, type Vec3 } from '../geom/vec';
import {
  Frame, frameNormal, to3D, offsetFrame, frameThroughLine, frameFromNormal, cloneFrame, frameFrom3Points,
  planeDistance, framesEqual, coplanar, rotateAboutLine, flipFrame, alignToView,
} from '../geom/frame';
import { frameOnFace, frameThroughAxis, nearestEdge, outlineHasEdge, type Face } from '../geom/faces';
import { snapHingeAngle, wrapPi, type HingeSnapReason } from '../geom/planeSnap';
import { SetPlane, SetNamedPlanes } from '../commands/commands';
import { isDimension, newId, type Entity } from '../model/types';
import type { SnapKind } from '../snap/snap';
import type { OverlayState } from '../view/overlay';
import { fmt, type ChipAction, type PenEvent, type Tool, type ToolContext, type ToolButton } from './tool';

/** What the plane turns about: a picked edge, or the plane's own u / v axis through its origin. */
type HingeState = { kind: 'u' } | { kind: 'v' } | { kind: 'edge'; a: Vec3; b: Vec3 };

type EdgeOption = 'face' | 'wall' | 'flat' | 'cross';

/** A picked straight edge and the planes it offers. */
interface EdgeCtx { a: Vec3; b: Vec3; near: Vec3; own: Vec3; faces: { frame: Frame; outline: Vec3[] }[]; faceIdx: number; option: EdgeOption }

type Target =
  | { kind: 'point'; p: Vec3; snapKind: SnapKind }
  | { kind: 'edge'; e: Entity; a: Vec3; b: Vec3; near: Vec3 }
  | { kind: 'shape'; e: Entity }
  | { kind: 'axis'; axis: 'u' | 'v' }
  | { kind: 'face'; face: Face; p: Vec3; n?: Vec3 };

export interface Placement {
  frame: Frame;
  hinge: HingeState;
  msg: string;
  ghost: Vec3[];
  edge?: EdgeCtx;
  face?: { face: Face; hit: Vec3 };
}

interface Gizmo {
  c: Vec3; n: Vec3; d: Vec3; e0: Vec3;
  tip: Vec3; knob: Vec3; arc: Vec3[]; hinge: [Vec3, Vec3];
}

type Drag =
  | { mode: 'press'; startPx: Vec2 }
  | { mode: 'offset'; startPx: Vec2; start: Frame; c: Vec3; n: Vec3; t0: number; moved: boolean; off: number }
  | { mode: 'rotate'; startPx: Vec2; start: Frame; c: Vec3; d: Vec3; n0: Vec3; e0: Vec3; theta: number | null; raw: number; angle: number; moved: boolean };

const REASON: Record<HingeSnapReason, string> = {
  point: 'through point', face: 'parallel to face', horizontal: 'horizontal', vertical: 'vertical', step: '', free: '',
};

const deg = (r: number) => Math.round((r * 180) / Math.PI * 10) / 10;

/**
 * Work plane tool.
 *
 * Place: tap a face, edge or point (a ghost shows the result first); the tool
 * then returns to the one you came from. Adjust: drag the blue arrow to offset,
 * drag the orange arc to swing the plane about the orange hinge (snaps to
 * steps, horizontal/vertical, points and faces). Tap either handle to type a
 * value. Tap the plane's red/green axis to make it the hinge.
 */
export class PlaneTool implements Tool {
  readonly id = 'plane';
  readonly name = 'Work plane';

  private hinge: HingeState = { kind: 'u' };
  /** The plane the hinge belongs to; the hinge resets when the plane changes elsewhere. */
  private hingeFrame: Frame | null = null;
  private edge: EdgeCtx | null = null;
  private lastFace: { face: Face; hit: Vec3 } | null = null;
  private drag: Drag | null = null;
  private threePts: Vec3[] | null = null;
  private hot: 'offset' | 'rotate' | null = null;

  constructor(private ctx: ToolContext) {}

  hint() {
    if (this.threePts) return `Tap point ${this.threePts.length + 1} of 3`;
    return 'Tap a face, edge or point · drag the arrow to offset, the arc to rotate';
  }
  activate() { this.ctx.overlay.setLive(() => this.liveState()); }
  deactivate() { this.cancel(); this.ctx.overlay.setLive(null); }
  cancel() {
    this.drag = null;
    this.threePts = null;
    this.hot = null;
    this.ctx.overlay.clear();
    this.ctx.view.setHighlight(new Map());
  }

  // ── Hinge ─────────────────────────────────────────────────

  private hingeValid(): boolean {
    // While a handle is dragged the plane moves under the hinge on purpose.
    if (this.drag && this.drag.mode !== 'press') return true;
    return !!this.hingeFrame && framesEqual(this.hingeFrame, this.ctx.doc.activePlane, 1e-6);
  }

  private currentHinge(): { p: Vec3; d: Vec3; len?: number; state: HingeState } {
    const f = this.ctx.doc.activePlane;
    if (!this.hingeValid()) { this.hinge = { kind: 'u' }; this.edge = null; this.lastFace = null; }
    const h = this.hinge;
    if (h.kind === 'edge') {
      const d = this.drag;
      const shift = d?.mode === 'offset' ? scale3(d.n, d.off) : ([0, 0, 0] as Vec3);
      const a = add3(h.a, shift), b = add3(h.b, shift);
      return { p: a, d: norm3(sub3(b, a)), len: dist3(a, b), state: { kind: 'edge', a, b } };
    }
    return { p: f.origin, d: h.kind === 'v' ? f.y : f.x, state: h };
  }

  private gizmo(): Gizmo {
    const f = this.ctx.doc.activePlane;
    const n = frameNormal(f);
    const h = this.currentHinge();
    // Handle sits on the hinge where it is nearest the view centre, so it stays in view.
    let t = dot3(sub3(this.ctx.vp.target(), h.p), h.d);
    if (h.len !== undefined) t = Math.max(0, Math.min(h.len, t));
    const c = add3(h.p, scale3(h.d, t));
    const upp = this.ctx.vp.unitsPerPx(c);
    const e0 = norm3(cross3(n, h.d));
    const R = 58 * upp;
    const arc: Vec3[] = [];
    for (let a = -55; a <= 55; a += 5) {
      const r = (a * Math.PI) / 180;
      arc.push(add3(c, add3(scale3(e0, R * Math.cos(r)), scale3(n, R * Math.sin(r)))));
    }
    const hinge: [Vec3, Vec3] = h.state.kind === 'edge'
      ? [h.state.a, h.state.b]
      : [add3(c, scale3(h.d, -160 * upp)), add3(c, scale3(h.d, 160 * upp))];
    return { c, n, d: h.d, e0, tip: add3(c, scale3(n, 80 * upp)), knob: add3(c, scale3(e0, R)), arc, hinge };
  }

  private liveState(): OverlayState {
    if (this.threePts) return {};
    const g = this.gizmo();
    const st: OverlayState = {
      polys: [
        { pts: g.hinge, cls: 'hinge' },
        { pts: [g.c, g.tip], cls: 'giz-arrow' },
        { pts: g.arc, cls: 'giz-arc' },
      ],
      knobs: [
        { at: g.tip, cls: `blue${this.hot === 'offset' ? ' hot' : ''}` },
        { at: g.knob, cls: `orange${this.hot === 'rotate' ? ' hot' : ''}` },
      ],
    };
    if (this.drag?.mode === 'rotate') {
      // Where the plane was when the turn started.
      const d = this.drag;
      const R = dist3(g.knob, g.c);
      st.polys!.push({ pts: [d.c, add3(d.c, scale3(d.e0, R * 1.3))], cls: 'giz-arc-was' });
    }
    return st;
  }

  private gizmoHit(px: Vec2): 'offset' | 'rotate' | null {
    if (this.threePts) return null;
    const g = this.gizmo();
    const vp = this.ctx.vp;
    const c = vp.project(g.c), tip = vp.project(g.tip);
    const knob = vp.project(g.knob);
    // Knobs are generous; the shafts are thin so geometry under them stays tappable.
    if (tip && dist2(px, tip) < 18) return 'offset';
    if (knob && dist2(px, knob) < 18) return 'rotate';
    if (c && tip && segDist(px, c, tip) < 7) return 'offset';
    let prev: Vec2 | null = null;
    for (const p of g.arc) {
      const s = vp.project(p);
      if (s && prev && segDist(px, prev, s) < 7) return 'rotate';
      prev = s;
    }
    return null;
  }

  // ── Targets and placements ────────────────────────────────

  private target(px: Vec2): Target | null {
    const ctx = this.ctx;
    const k = ctx.snap.pick3D(px, 16);
    if (k) return { kind: 'point', p: k.p, snapKind: k.kind };
    const ed = ctx.view.pickEdge(px, 12);
    if (ed) return { kind: 'edge', ...ed };
    const e = ctx.view.pick(px, 12, (x) => !isDimension(x));
    if (e) return { kind: 'shape', e };
    const ax = this.axisHit(px);
    if (ax) return { kind: 'axis', axis: ax };
    const fh = ctx.view.pickFace(px);
    if (fh) return { kind: 'face', face: fh.face, p: fh.p, n: fh.normal };
    return null;
  }

  /** The plane's red (u) or green (v) axis line through its origin. */
  private axisHit(px: Vec2): 'u' | 'v' | null {
    const f = this.ctx.doc.activePlane;
    const upp = this.ctx.vp.unitsPerPx(f.origin);
    const L = Math.max(this.ctx.vp.width, this.ctx.vp.height) * upp;
    let best: 'u' | 'v' | null = null;
    let bd = 10;
    for (const [axis, dir] of [['u', f.x], ['v', f.y]] as const) {
      const a = this.ctx.vp.project(add3(f.origin, scale3(dir, -L)));
      const b = this.ctx.vp.project(add3(f.origin, scale3(dir, L)));
      if (!a || !b) continue;
      const d = segDist(px, a, b);
      if (d < bd) { bd = d; best = axis; }
    }
    return best;
  }

  private square(f: Frame, at: Vec3, px: number): Vec3[] {
    const s = px * this.ctx.vp.unitsPerPx(at);
    const p = (u: number, v: number) => add3(at, add3(scale3(f.x, u * s), scale3(f.y, v * s)));
    return [p(-1, -1), p(1, -1), p(1, 1), p(-1, 1)];
  }

  private edgeCtx(t: { e: Entity; a: Vec3; b: Vec3; near: Vec3 }): EdgeCtx {
    const cam = this.ctx.vp.cameraPosition();
    const faces = this.ctx.view.facesOf(t.e.id)
      .filter((f) => (f.kind === 'side' || f.kind === 'cap') && outlineHasEdge(f.outline, t.a, t.b))
      .sort((p, q) => dot3(q.normal, sub3(cam, t.near)) - dot3(p.normal, sub3(cam, t.near)))
      .map((f) => ({ frame: frameOnFace(f, t.near, cam), outline: f.outline }));
    const cur = this.ctx.doc.activePlane;
    const ctx: EdgeCtx = { a: t.a, b: t.b, near: t.near, own: frameNormal(t.e.plane), faces, faceIdx: 0, option: 'wall' };
    // Default: the face the edge borders (one we aren't on already), else a wall standing on it.
    const fi = faces.findIndex((f) => !coplanar(f.frame, cur));
    if (fi >= 0) { ctx.option = 'face'; ctx.faceIdx = fi; }
    else if (coplanar(this.edgeFrame(ctx, 'wall').frame, cur)) ctx.option = 'flat';
    return ctx;
  }

  private edgeFrame(c: EdgeCtx, option: EdgeOption): { frame: Frame; msg: string; hinge: HingeState } {
    const cam = this.ctx.vp.cameraPosition();
    const dir = norm3(sub3(c.b, c.a));
    const edge: HingeState = { kind: 'edge', a: c.a, b: c.b };
    if (option === 'face' && !c.faces.length) option = 'wall';
    switch (option) {
      case 'face':
        return { frame: c.faces[c.faceIdx % c.faces.length].frame, msg: 'Plane on the face next to the edge', hinge: edge };
      case 'wall':
        return { frame: alignToView(frameThroughLine(c.a, c.b, cross3(dir, c.own)), cam), msg: 'Wall standing on the edge', hinge: edge };
      case 'flat':
        return { frame: alignToView(frameThroughLine(c.a, c.b, c.own), cam), msg: 'Flat through the edge', hinge: edge };
      case 'cross': {
        const end = dist3(c.near, c.b) < dist3(c.near, c.a) ? c.b : c.a;
        return { frame: alignToView(frameFromNormal(end, dir), cam), msg: 'Cross-section at the edge end', hinge: { kind: 'u' } };
      }
    }
  }

  private edgeGhost(c: EdgeCtx, f: Frame, hinge: HingeState): Vec3[] {
    if (hinge.kind !== 'edge') return this.square(f, f.origin, 40);
    if (c.option === 'face' && c.faces.length) return c.faces[c.faceIdx % c.faces.length].outline;
    // Rectangle standing on the edge, on the plane's far side from the edge.
    const len = dist3(c.a, c.b);
    const h = Math.max(len * 0.6, 40 * this.ctx.vp.unitsPerPx(c.near));
    const dir = norm3(sub3(c.b, c.a));
    let up = norm3(cross3(frameNormal(f), dir));
    if (dot3(up, f.y) < 0) up = scale3(up, -1);
    return [c.a, c.b, add3(c.b, scale3(up, h)), add3(c.a, scale3(up, h))];
  }

  private faceFrame(face: Face, hit: Vec3, n?: Vec3): Frame {
    return frameOnFace(face, hit, this.ctx.vp.cameraPosition(), n);
  }

  /** Placement on a face, or null if the plane is already there. */
  facePlacement(face: Face, hit: Vec3, n?: Vec3): Placement | null {
    const frame = this.faceFrame(face, hit, n);
    if (coplanar(frame, this.ctx.doc.activePlane)) return null;
    return this.facePlacementFrom(face, hit, frame);
  }

  private facePlacementFrom(face: Face, hit: Vec3, frame: Frame): Placement {
    const curved = face.kind === 'curved';
    const hinge: HingeState = curved ? { kind: 'u' } : (() => { const [a, b] = nearestEdge(face.outline, hit); return { kind: 'edge', a, b } as HingeState; })();
    const ghost = curved ? this.square(frame, hit, 45) : face.outline;
    return { frame, hinge, msg: curved ? 'Plane touching the curved face' : 'Plane on the face', ghost, face: { face, hit } };
  }

  private placement(t: Target): Placement | null {
    const cur = this.ctx.doc.activePlane;
    switch (t.kind) {
      case 'point': {
        const frame = { ...cloneFrame(cur), origin: t.p };
        return { frame, hinge: { kind: 'u' }, msg: 'Plane moved to the point', ghost: this.square(frame, t.p, 30) };
      }
      case 'edge': {
        const c = this.edgeCtx(t);
        const r = this.edgeFrame(c, c.option);
        return { ...r, ghost: this.edgeGhost(c, r.frame, r.hinge), edge: c };
      }
      case 'shape': {
        const e = t.e;
        const origin =
          e.type === 'circle' || e.type === 'arc' ? to3D(e.plane, e.c)
          : to3D(e.plane, (e as { pts: Vec2[] }).pts[0]);
        const frame = { ...cloneFrame(e.plane), origin };
        return { frame, hinge: { kind: 'u' }, msg: 'Plane set to the shape', ghost: this.square(frame, origin, 40) };
      }
      case 'face':
        return this.facePlacementFrom(t.face, t.p, this.faceFrame(t.face, t.p, t.n));
      case 'axis':
        return null;
    }
  }

  // ── Applying ──────────────────────────────────────────────

  private apply(f: Frame, hinge: HingeState) {
    const cur = this.ctx.doc.activePlane;
    this.hinge = hinge;
    // Set before running: the plane change refreshes the UI, which checks the hinge.
    this.hingeFrame = cloneFrame(f);
    if (!framesEqual(cur, f, 1e-9)) this.ctx.run(new SetPlane(cur, f));
    this.hingeFrame = cloneFrame(this.ctx.doc.activePlane);
    this.ctx.ui.refreshContext();
  }

  /** Commit a placement. `leave` returns to the tool the plane tool was opened from. */
  place(pl: Placement, leave: boolean) {
    this.edge = pl.edge ?? null;
    this.lastFace = pl.face ?? null;
    this.apply(pl.frame, pl.hinge);
    this.ctx.overlay.clear();
    this.ctx.view.setHighlight(new Map());
    this.showChip(pl.msg);
    if (leave) this.ctx.endPlaneMode();
  }

  private showChip(msg: string) {
    const actions: ChipAction[] = [];
    if (this.edge && this.hingeValid()) {
      if (this.edge.faces.length) actions.push({ label: this.edge.faces.length > 1 ? 'Other face' : 'Face', run: () => this.setEdgeOption('face', true) });
      actions.push({ label: 'Wall', run: () => this.setEdgeOption('wall') });
      actions.push({ label: 'Flat', run: () => this.setEdgeOption('flat') });
      actions.push({ label: 'Cross-section', run: () => this.setEdgeOption('cross') });
    }
    if (this.lastFace?.face.axis && this.hingeValid()) actions.push({ label: 'Through axis', run: () => this.throughAxis() });
    actions.push({ label: 'Flip', run: () => this.flip() });
    actions.push({ label: 'Adjust', primary: true, run: () => { this.ctx.ui.hideChip(); this.ctx.enterPlaneMode(); } });
    this.ctx.ui.chip(msg, actions, 6000);
  }

  private setEdgeOption(option: EdgeOption, nextFace = false) {
    const c = this.edge;
    if (!c) return;
    if (option === 'face' && c.faces.length) c.faceIdx = nextFace && c.option === 'face' ? (c.faceIdx + 1) % c.faces.length : c.faceIdx;
    c.option = option;
    const r = this.edgeFrame(c, option);
    this.apply(r.frame, r.hinge);
    this.edge = c;
    this.showChip(r.msg);
  }

  private throughAxis() {
    const lf = this.lastFace;
    if (!lf) return;
    const f = frameThroughAxis(lf.face, lf.hit, this.ctx.vp.cameraPosition());
    if (!f) return;
    this.apply(f, { kind: 'v' });
    this.lastFace = null;
    this.showChip('Plane through the axis');
  }

  private flip() {
    const keep = this.hingeValid() ? this.hinge : { kind: 'u' as const };
    const edge = this.edge;
    this.apply(flipFrame(this.ctx.doc.activePlane), keep);
    this.edge = edge;
    this.ctx.ui.toast('Plane flipped');
  }

  // ── Pen events ────────────────────────────────────────────

  hover(e: PenEvent) {
    if (this.drag) return;
    const ctx = this.ctx;
    const hit = this.gizmoHit(e.px);
    this.hot = hit;
    if (hit) {
      const g = this.gizmo();
      ctx.overlay.set({ labels: [{ at: hit === 'offset' ? g.tip : g.knob, text: hit === 'offset' ? 'Drag: offset · tap: type' : 'Drag: rotate · tap: type' }] });
      ctx.view.setHighlight(new Map());
      return;
    }
    const t = this.target(e.px);
    if (this.threePts) {
      const p = t?.kind === 'point' ? t : null;
      ctx.overlay.set({ marker: p ? { at: p.p, kind: p.snapKind } : null, dots: this.threePts });
      return;
    }
    if (!t) { ctx.overlay.clear(); ctx.view.setHighlight(new Map()); return; }
    if (t.kind === 'axis') {
      const f = ctx.doc.activePlane;
      const upp = ctx.vp.unitsPerPx(f.origin);
      const dir = t.axis === 'u' ? f.x : f.y;
      ctx.overlay.set({
        polys: [{ pts: [add3(f.origin, scale3(dir, -200 * upp)), add3(f.origin, scale3(dir, 200 * upp))], cls: 'hinge-hover' }],
        labels: [{ at: f.origin, text: `Tap: rotate about the ${t.axis === 'u' ? 'red' : 'green'} axis` }],
      });
      ctx.view.setHighlight(new Map());
      return;
    }
    const pl = this.placement(t);
    if (!pl) return;
    const centre = pl.ghost.reduce((s, p) => add3(s, scale3(p, 1 / pl.ghost.length)), [0, 0, 0] as Vec3);
    const L = 40 * ctx.vp.unitsPerPx(centre);
    ctx.overlay.set({
      polys: [
        { pts: pl.ghost, closed: true, cls: 'ghost' },
        { pts: [centre, add3(centre, scale3(frameNormal(pl.frame), L))], cls: 'ghost-arrow' },
      ],
      marker: t.kind === 'point' ? { at: t.p, kind: t.snapKind } : null,
      labels: [{ at: centre, text: pl.msg }],
    });
    ctx.view.setHighlight(t.kind === 'edge' || t.kind === 'shape' ? new Map([[t.e.id, '#2563eb']]) : new Map());
  }

  down(e: PenEvent) {
    const hit = this.gizmoHit(e.px);
    if (hit === 'offset') {
      const g = this.gizmo();
      this.drag = { mode: 'offset', startPx: e.px, start: cloneFrame(this.ctx.doc.activePlane), c: g.c, n: g.n, t0: this.paramOnNormal(e.px, g.c, g.n) ?? 0, moved: false, off: 0 };
    } else if (hit === 'rotate') {
      const g = this.gizmo();
      const d: Drag = { mode: 'rotate', startPx: e.px, start: cloneFrame(this.ctx.doc.activePlane), c: g.c, d: g.d, n0: g.n, e0: g.e0, theta: null, raw: 0, angle: 0, moved: false };
      d.theta = this.thetaAt(e.px, d);
      this.drag = d;
    } else {
      this.drag = { mode: 'press', startPx: e.px };
    }
    this.hot = hit;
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

  /** Angle of the pen around the hinge, in the plane perpendicular to it. */
  private thetaAt(px: Vec2, d: { c: Vec3; d: Vec3; n0: Vec3; e0: Vec3 }): number | null {
    const r = this.ctx.vp.ray(px);
    const den = dot3(r.dir, d.d);
    if (Math.abs(den) < 0.12) return null; // looking along the hinge's plane edge-on
    const t = dot3(sub3(d.c, r.origin), d.d) / den;
    if (t <= 0) return null;
    const v = sub3(add3(r.origin, scale3(r.dir, t)), d.c);
    if (len3(v) < 1e-9) return null;
    return Math.atan2(dot3(v, d.n0), dot3(v, d.e0));
  }

  move(e: PenEvent) {
    const d = this.drag;
    if (!d || d.mode === 'press') return;
    if (!d.moved && dist2(e.px, d.startPx) < 6) return;
    d.moved = true;
    const ctx = this.ctx;
    const free = ctx.snapSuspended();
    if (d.mode === 'offset') {
      let off: number;
      const t = this.paramOnNormal(e.px, d.c, d.n);
      if (t !== null) off = t - d.t0;
      else off = -(e.px[1] - d.startPx[1]) * ctx.vp.unitsPerPx(d.c);
      if (!free) {
        const g = ctx.doc.settings.gridStep;
        off = Math.round(off / g) * g;
      }
      // Snap so the plane passes through a hovered key point.
      const k = free ? null : ctx.snap.pick3D(e.px, 12);
      if (k) off = planeDistance(d.start, k.p);
      d.off = off;
      ctx.doc._setPlane(offsetFrame(d.start, off));
      ctx.overlay.set({
        labels: [{ at: add3(d.c, scale3(d.n, off)), text: `Offset ${fmt(off)}`, strong: true }],
        marker: k ? { at: k.p, kind: k.kind } : null,
      });
      return;
    }
    // Rotate: follow the pen around the hinge, unwrapping across ±180°.
    const th = this.thetaAt(e.px, d);
    if (th !== null && d.theta !== null) d.raw += wrapPi(th - d.theta);
    else if (th === null) d.raw = -(e.px[1] - d.startPx[1]) * 0.01;
    d.theta = th;
    let res: { angle: number; reason: HingeSnapReason } = { angle: d.raw, reason: 'free' };
    let marker: OverlayState['marker'] = null;
    if (!free) {
      const k = ctx.snap.pick3D(e.px, 12);
      const fh = k ? null : ctx.view.pickFace(e.px);
      const faceNormal = fh && fh.face.kind !== 'curved' ? fh.face.normal : null;
      const step = (ctx.doc.settings.angleStep * Math.PI) / 180;
      res = snapHingeAngle({ n0: d.n0, p: d.c, d: d.d, angle: d.raw, step, point: k?.p ?? null, faceNormal });
      if (res.reason === 'point' && k) marker = { at: k.p, kind: k.kind };
    }
    d.angle = res.angle;
    ctx.doc._setPlane(rotateAboutLine(d.start, d.c, d.d, res.angle));
    const why = REASON[res.reason];
    const g = this.gizmo();
    ctx.overlay.set({ labels: [{ at: g.knob, text: `${deg(res.angle)}°${why ? ` · ${why}` : ''}`, strong: true }], marker });
  }

  up(e: PenEvent) {
    const d = this.drag;
    if (!d) return;
    const hingeNow = this.currentHingeState(); // includes the offset while dragging
    this.drag = null;
    if (d.mode === 'press') {
      if (dist2(e.px, d.startPx) < 10) this.tap(e.px);
      return;
    }
    if (!d.moved) {
      // Tapped a handle: type an exact value.
      if (d.mode === 'offset') void this.offsetPrompt();
      else void this.anglePrompt();
      return;
    }
    const after = cloneFrame(this.ctx.doc.activePlane);
    this.ctx.doc._setPlane(d.start);
    const edge = this.edge;
    this.apply(after, hingeNow);
    this.edge = d.mode === 'rotate' ? edge : null;
    this.ctx.overlay.clear();
  }

  private currentHingeState(): HingeState {
    return this.currentHinge().state;
  }

  private tap(px: Vec2) {
    const ctx = this.ctx;
    const t = this.target(px);
    if (this.threePts) {
      const p = t?.kind === 'point' ? t.p : t?.kind === 'face' ? t.p : ctx.hit(px)?.p3;
      if (!p) return;
      this.threePts.push(p);
      if (this.threePts.length === 3) {
        const f = frameFrom3Points(this.threePts[0], this.threePts[1], this.threePts[2]);
        this.threePts = null;
        ctx.ui.refreshContext();
        if (f) this.place({ frame: alignToView(f, ctx.vp.cameraPosition()), hinge: { kind: 'u' }, msg: 'Plane through 3 points', ghost: [] }, true);
        else ctx.ui.toast('Points are in a line — pick three that span a plane');
        return;
      }
      ctx.overlay.set({ dots: this.threePts });
      return;
    }
    if (!t) return;
    if (t.kind === 'axis') {
      this.currentHinge();
      this.hinge = { kind: t.axis };
      this.hingeFrame = cloneFrame(ctx.doc.activePlane);
      this.edge = null;
      ctx.ui.toast(`Rotating about the ${t.axis === 'u' ? 'red' : 'green'} axis`);
      ctx.ui.refreshContext();
      ctx.overlay.clear();
      return;
    }
    const pl = this.placement(t);
    if (pl) this.place(pl, true);
  }

  // ── Typed values ──────────────────────────────────────────

  private async offsetPrompt() {
    const v = await this.ctx.ui.askNumber('Offset plane along its normal', this.ctx.doc.settings.gridStep, 'mm');
    if (v == null || v === 0) return;
    const f = this.ctx.doc.activePlane;
    const h = this.currentHingeState();
    const n = frameNormal(f);
    const hinge: HingeState = h.kind === 'edge' ? { kind: 'edge', a: add3(h.a, scale3(n, v)), b: add3(h.b, scale3(n, v)) } : h;
    this.apply(offsetFrame(f, v), hinge);
    this.edge = null;
  }

  private async anglePrompt() {
    const v = await this.ctx.ui.askNumber('Rotate about the orange hinge', 90, '°');
    if (v == null || v === 0) return;
    const g = this.gizmo();
    const h = this.currentHingeState();
    const edge = this.edge;
    this.apply(rotateAboutLine(this.ctx.doc.activePlane, g.c, g.d, (v * Math.PI) / 180), h);
    this.edge = edge;
  }

  private savePlane() {
    const doc = this.ctx.doc;
    const name = window.prompt('Name for this plane', `Plane ${doc.planes.length + 1}`);
    if (!name) return;
    this.ctx.run(new SetNamedPlanes(doc.planes, [...doc.planes, { id: newId('p'), name, frame: cloneFrame(doc.activePlane) }]));
    this.ctx.ui.toast(`Saved “${name}”`);
  }

  contextButtons(): ToolButton[] {
    const h = this.currentHingeState();
    const out: ToolButton[] = [];
    if (h.kind === 'edge' && this.edge) {
      const c = this.edge;
      if (c.faces.length) out.push({ id: 'face', label: c.faces.length > 1 ? 'Other face' : 'Face', icon: '', active: c.option === 'face', run: () => this.setEdgeOption('face', true) });
      out.push(
        { id: 'wall', label: 'Wall', icon: '', active: c.option === 'wall', run: () => this.setEdgeOption('wall') },
        { id: 'flat', label: 'Flat', icon: '', active: c.option === 'flat', run: () => this.setEdgeOption('flat') },
        { id: 'cross', label: 'Cross-section', icon: '', active: c.option === 'cross', run: () => this.setEdgeOption('cross') },
      );
    }
    out.push(
      { id: 'flip', label: 'Flip', icon: 'mirror', run: () => this.flip() },
      { id: 'offset', label: 'Offset…', icon: 'offset', run: () => void this.offsetPrompt() },
      { id: 'angle', label: 'Angle…', icon: 'rotate', run: () => void this.anglePrompt() },
      { id: 'hu', label: 'Red axis', icon: '', active: h.kind === 'u', run: () => this.setAxisHinge('u') },
      { id: 'hv', label: 'Green axis', icon: '', active: h.kind === 'v', run: () => this.setAxisHinge('v') },
      { id: 'three', label: '3 points', icon: 'triangle', active: !!this.threePts, run: () => { this.threePts = this.threePts ? null : []; this.ctx.overlay.clear(); this.ctx.ui.refreshContext(); } },
      { id: 'save', label: 'Save', icon: 'bookmark', run: () => this.savePlane() },
      { id: 'done', label: 'Done', icon: 'check', run: () => this.ctx.endPlaneMode() },
    );
    return out;
  }

  private setAxisHinge(axis: 'u' | 'v') {
    this.currentHinge();
    this.hinge = { kind: axis };
    this.hingeFrame = cloneFrame(this.ctx.doc.activePlane);
    this.edge = null;
    this.ctx.ui.refreshContext();
  }
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
