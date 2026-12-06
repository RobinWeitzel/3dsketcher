import type { Vec2 } from '../geom/vec';
import type { App } from '../app';
import type { PenEvent } from '../tools/tool';

const TAP_MS = 320;
const TAP_MOVE_PX = 14;
const PEN_RECENT_MS = 350;
/** Press and hold this long on a face (drawing tools) to move the plane there. */
const PLANE_HOLD_MS = 550;
const PLANE_HOLD_PX = 8;
const DRAW_TOOLS = new Set(['pen', 'line', 'rect', 'circle', 'arc']);

/**
 * Routes input:
 *  - pen (and left mouse) → the active tool
 *  - touch → camera (OrbitControls), plus gestures:
 *      2-finger tap = undo, 3-finger tap = redo
 *  - palm rejection: while the pen is down or hovering, touches never move
 *    the camera; a finger held still instead suspends snapping
 */
export class InputRouter {
  private penId: number | null = null;
  private lastPenTime = -Infinity;
  private touches = new Map<number, { start: Vec2; pos: Vec2; t0: number; blocked: boolean }>();
  private gesture: { max: number; t0: number; moved: boolean } | null = null;
  private planeHold: { timer: number; px: Vec2 } | null = null;
  /** The current pen stroke was used up by the plane shortcut. */
  private swallow = false;

  constructor(private app: App) {
    const canvas = app.vp.canvas;
    // Window-level capture runs before OrbitControls' own canvas listeners,
    // so we can veto touches (palm rejection) and keep the pen away from it.
    window.addEventListener('pointerdown', (e) => this.onDown(e), true);
    window.addEventListener('pointermove', (e) => this.onMove(e), true);
    window.addEventListener('pointerup', (e) => this.onUp(e), true);
    window.addEventListener('pointercancel', (e) => this.onUp(e, true), true);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('keyup', (e) => { if (e.key === 'Alt') this.app.setSnapHeld('alt', false); });
    window.addEventListener('blur', () => this.app.setSnapHeld('alt', false));
  }

  private isPen(e: PointerEvent) {
    return e.pointerType === 'pen' || (e.pointerType === 'mouse' && (e.button === 0 || (e.buttons & 1) === 1 || e.type === 'pointermove'));
  }

  private onCanvas(e: Event) { return e.target === this.app.vp.canvas; }

  private ev(e: PointerEvent): PenEvent {
    const vp = this.app.vp;
    const samples: Vec2[] = [];
    if (typeof e.getCoalescedEvents === 'function') {
      const list = e.getCoalescedEvents();
      for (let i = 0; i < list.length - 1; i++) samples.push(vp.local(list[i].clientX, list[i].clientY));
    }
    return { px: vp.local(e.clientX, e.clientY), samples, pressure: e.pressure, time: e.timeStamp };
  }

  private penActive(now: number) {
    return this.penId !== null || now - this.lastPenTime < PEN_RECENT_MS;
  }

  private onDown(e: PointerEvent) {
    if (!this.onCanvas(e)) return;
    if (e.pointerType === 'touch') {
      const blocked = this.penActive(e.timeStamp);
      this.touches.set(e.pointerId, { start: [e.clientX, e.clientY], pos: [e.clientX, e.clientY], t0: e.timeStamp, blocked });
      // Multi-finger taps are tracked even for blocked touches, so undo works
      // right after lifting the pen.
      if (!this.gesture) this.gesture = { max: 0, t0: e.timeStamp, moved: false };
      this.gesture.max = Math.max(this.gesture.max, this.touches.size);
      if (blocked) {
        // Palm / modifier finger: keep it away from the camera.
        e.stopImmediatePropagation();
        e.preventDefault();
        this.updateFingerModifier();
      }
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return; // right/middle → orbit/pan
    if (!this.isPen(e)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    try { this.app.vp.canvas.setPointerCapture(e.pointerId); } catch { /* synthetic or already released */ }
    this.penId = e.pointerId;
    this.lastPenTime = e.timeStamp;
    // Barrel button held while touching down (when the browser reports it).
    this.app.setSnapHeld('barrel', (e.buttons & 2) === 2);
    const ev = this.ev(e);
    this.swallow = false;
    this.armPlaneHold(ev.px);
    this.app.tool.down(ev);
  }

  private armPlaneHold(px: Vec2) {
    this.disarmPlaneHold();
    const app = this.app;
    if (!app.doc.settings.planeShortcut || !DRAW_TOOLS.has(app.tool.id) || app.tool.busy?.()) return;
    const timer = window.setTimeout(() => {
      this.planeHold = null;
      if (this.penId !== null && app.planeFromHold(px)) this.swallow = true;
    }, PLANE_HOLD_MS);
    this.planeHold = { timer, px };
  }

  private disarmPlaneHold() {
    if (this.planeHold) clearTimeout(this.planeHold.timer);
    this.planeHold = null;
  }

  private onMove(e: PointerEvent) {
    if (e.pointerType === 'touch') {
      const t = this.touches.get(e.pointerId);
      if (!t) return;
      t.pos = [e.clientX, e.clientY];
      if (Math.hypot(t.pos[0] - t.start[0], t.pos[1] - t.start[1]) > TAP_MOVE_PX && this.gesture) this.gesture.moved = true;
      if (t.blocked) { e.stopImmediatePropagation(); this.updateFingerModifier(); }
      return;
    }
    if (e.pointerType === 'mouse' && (e.buttons & 6)) return;
    if (!this.isPen(e)) return;
    if (this.penId !== null && e.pointerId === this.penId) {
      e.stopImmediatePropagation();
      this.lastPenTime = e.timeStamp;
      if (this.swallow) return;
      if (e.pointerType === 'pen') this.app.setSnapHeld('barrel', (e.buttons & 2) === 2);
      const ev = this.ev(e);
      if (this.planeHold && Math.hypot(ev.px[0] - this.planeHold.px[0], ev.px[1] - this.planeHold.px[1]) > PLANE_HOLD_PX) this.disarmPlaneHold();
      this.app.tool.move(ev);
    } else if (this.onCanvas(e) && this.penId === null) {
      if (e.pointerType === 'pen') this.lastPenTime = e.timeStamp;
      this.app.tool.hover(this.ev(e));
    }
  }

  private onUp(e: PointerEvent, cancelled = false) {
    if (e.pointerType === 'touch') {
      const t = this.touches.get(e.pointerId);
      if (!t) return;
      this.touches.delete(e.pointerId);
      if (t.blocked) { e.stopImmediatePropagation(); this.updateFingerModifier(); }
      if (this.touches.size === 0 && this.gesture) {
        const g = this.gesture;
        this.gesture = null;
        if (!cancelled && !g.moved && e.timeStamp - g.t0 < TAP_MS && this.penId === null) {
          if (g.max === 2) this.app.undo();
          else if (g.max === 3) this.app.redo();
        }
      }
      return;
    }
    if (this.penId === null || e.pointerId !== this.penId) return;
    e.stopImmediatePropagation();
    this.penId = null;
    this.lastPenTime = e.timeStamp;
    this.disarmPlaneHold();
    if (this.swallow) { this.swallow = false; this.app.setSnapHeld('barrel', false); return; }
    if (cancelled) this.app.tool.cancel();
    else this.app.tool.up(this.ev(e));
    this.app.setSnapHeld('barrel', false);
  }

  /** A finger resting still on the canvas while using the pen disables snapping. */
  private updateFingerModifier() {
    let held = false;
    for (const t of this.touches.values()) {
      if (t.blocked && Math.hypot(t.pos[0] - t.start[0], t.pos[1] - t.start[1]) < 40) held = true;
    }
    this.app.setSnapHeld('finger', held);
  }

  private onKey(e: KeyboardEvent) {
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Alt') { e.preventDefault(); this.app.setSnapHeld('alt', true); return; }
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) this.app.redo(); else this.app.undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); this.app.redo(); return; }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); this.app.storage.saveFile(); return; }
    if (mod) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.app.tool.id === 'select') {
      const sel = this.app.tools.select as unknown as { contextButtons(): { id: string; run(): void }[] };
      sel.contextButtons().find((b) => b.id === 'delete')?.run();
      return;
    }
    if (e.key === 'Escape') { this.app.tool.cancel(); this.app.ui.hideChip(); this.app.ui.refresh(); return; }
    const map: Record<string, string> = { p: 'pen', l: 'line', r: 'rect', c: 'circle', a: 'arc', e: 'eraser', m: 'measure', w: 'plane', v: 'select', t: 'trim', g: 'fillet', x: 'extrude', d: 'dimension' };
    const id = map[e.key.toLowerCase()];
    if (id) { this.app.setTool(id); return; }
    if (e.key === '1') this.app.setPreset('top');
    if (e.key === '2') this.app.setPreset('front');
    if (e.key === '3') this.app.setPreset('right');
    if (e.key === 'f') this.app.vp.lookAtPlane(this.app.doc.activePlane);
  }
}
