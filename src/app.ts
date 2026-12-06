import { SketchDocument } from './model/document';
import { History, SetPlane, ReplaceEntities, type Command } from './commands/commands';
import { regenerate } from './geom/features';
import { DEFAULT_STYLE, newId, isDimension, type Shape, type Style, type Entity } from './model/types';
import { expand } from './geom/entities';
import { Viewport } from './view/viewport';
import { EntityView } from './view/entityView';
import { SolidView } from './view/solidView';
import { PlaneView } from './view/planeView';
import { Overlay } from './view/overlay';
import { SnapEngine } from './snap/snap';
import { Ui } from './ui/ui';
import { InputRouter } from './input/router';
import { Storage } from './io/storage';
import { Frame, presetFrame, rayPlane, to2D, to3D, cloneFrame, frameNormal, type PresetName } from './geom/frame';
import { dot3, type Vec2 } from './geom/vec';
import type { Tool, ToolContext } from './tools/tool';
import { SmartPenTool } from './tools/smartPen';
import { LineTool, RectTool, CircleTool, ArcTool, EraserTool, MeasureTool } from './tools/drawTools';
import { PlaneTool } from './tools/planeTool';
import { SelectTool } from './tools/selectTool';
import { TrimTool, FilletTool, DimensionTool } from './tools/modelTools';
import { ExtrudeTool } from './tools/extrudeTool';
import { Exporter } from './io/export';

export class App {
  readonly doc = new SketchDocument();
  readonly history = new History(this.doc);
  readonly vp: Viewport;
  readonly view: EntityView;
  readonly solid: SolidView;
  readonly overlay: Overlay;
  readonly snap: SnapEngine;
  readonly ctx: ToolContext;
  readonly tools: Record<string, Tool>;
  readonly ui: Ui;
  readonly storage: Storage;
  readonly exporter: Exporter;
  tool: Tool;
  activeStyle: Style = { ...DEFAULT_STYLE };
  private snapHolds = new Set<string>();
  /** Tool to return to when the work plane tool closes. */
  private prevTool = 'pen';

  constructor(root: HTMLElement) {
    const vpEl = document.createElement('div');
    vpEl.id = 'viewport';
    root.append(vpEl);
    this.vp = new Viewport(vpEl);
    new PlaneView(this.doc, this.vp);
    this.overlay = new Overlay(this.vp);
    this.view = new EntityView(this.doc, this.vp, this.overlay);
    this.solid = new SolidView(this.doc, this.vp, this.view);
    this.snap = new SnapEngine(
      () => this.doc.visibleEntities().filter((e) => !isDimension(e)).flatMap(expand),
      (p) => this.vp.project(p),
      this.snapSettings(),
    );
    this.doc.subscribe((c) => {
      if (c.type === 'settings' || c.type === 'reset') this.snap.settings = this.snapSettings();
      if (c.type === 'plane' || c.type === 'reset') this.snap.clearInference();
    });

    // Extrusions follow their sketch: edits to source curves update them in the same undo step.
    this.history.setRegenerator((doc, changed) => {
      const r = regenerate(doc.entities, changed);
      return r.after.length ? new ReplaceEntities(r.before, r.after) : null;
    });

    this.ctx = this.makeContext();
    this.tools = {
      pen: new SmartPenTool(this.ctx),
      line: new LineTool(this.ctx),
      rect: new RectTool(this.ctx),
      circle: new CircleTool(this.ctx),
      arc: new ArcTool(this.ctx),
      eraser: new EraserTool(this.ctx),
      measure: new MeasureTool(this.ctx),
      plane: new PlaneTool(this.ctx),
      select: new SelectTool(this.ctx),
      trim: new TrimTool(this.ctx),
      fillet: new FilletTool(this.ctx),
      extrude: new ExtrudeTool(this.ctx),
      dimension: new DimensionTool(this.ctx),
    };
    this.tool = this.tools.pen;
    this.ui = new Ui(this, root);
    this.storage = new Storage(this);
    this.exporter = new Exporter(this);
    new InputRouter(this);

    if (!this.storage.loadLocal()) this.vp.viewIso();
    this.ui.refresh();
  }

  private snapSettings() {
    const s = this.doc.settings;
    return { enabled: s.snapEnabled, grid: s.gridSnap, gridStep: s.gridStep, angleStep: s.angleStep, tolPx: 16 };
  }

  private makeContext(): ToolContext {
    // `this.ui` is created after the tools, so services are looked up lazily.
    const app = this;
    const hit = (px: Vec2) => {
      const r = app.vp.ray(px);
      const p3 = rayPlane(app.doc.activePlane, r.origin, r.dir);
      if (!p3) return null;
      return { p: to2D(app.doc.activePlane, p3), p3, upp: app.vp.unitsPerPx(p3) };
    };
    return {
      doc: app.doc,
      history: app.history,
      vp: app.vp,
      view: app.view,
      get solid() { return app.solid; },
      overlay: app.overlay,
      snap: app.snap,
      get ui() { return app.ui; },
      style: () => ({ ...app.activeStyle }),
      hit,
      snapAt: (px, opts = {}) => {
        const h = hit(px);
        if (!h) return null;
        const res = app.snap.snap({ screen: px, plane: app.doc.activePlane, raw: h.p, unitsPerPx: h.upp, ...opts }, app.snapHeld);
        return { p: res.p, p3: to3D(app.doc.activePlane, res.p), res, upp: h.upp };
      },
      snapPoint: (p, opts = {}) => {
        const p3 = to3D(app.doc.activePlane, p);
        const px = app.vp.project(p3);
        if (!px) return null;
        const upp = app.vp.unitsPerPx(p3);
        const res = app.snap.snap({ screen: px, plane: app.doc.activePlane, raw: p, unitsPerPx: upp, ...opts }, app.snapHeld);
        return { p: res.p, p3: to3D(app.doc.activePlane, res.p), res, upp };
      },
      snapSuspended: () => app.snapHeld || !app.doc.settings.snapEnabled,
      entity: (shape: Shape, style?: Style): Entity => ({
        ...(shape as object), id: newId(), layerId: app.doc.activeLayerId,
        plane: cloneFrame(app.doc.activePlane), style: style ?? { ...app.activeStyle },
      }) as Entity,
      run: (cmd) => app.run(cmd),
      enterPlaneMode: () => { if (app.tool.id !== 'plane') app.setTool('plane'); },
      endPlaneMode: () => app.leavePlaneMode(),
    };
  }

  get snapHeld(): boolean { return this.snapHolds.size > 0; }

  setSnapHeld(source: string, held: boolean) {
    const before = this.snapHeld;
    if (held) this.snapHolds.add(source); else this.snapHolds.delete(source);
    if (before !== this.snapHeld && this.ui) this.ui.refresh();
  }

  run(cmd: Command) {
    this.history.execute(cmd);
  }

  setTool(id: string) {
    const t = this.tools[id];
    if (!t) return;
    // The plane tool is momentary: choosing it again goes back to where you were.
    if (id === 'plane' && this.tool.id === 'plane') { this.leavePlaneMode(); return; }
    if (id === 'plane') this.prevTool = this.tool.id;
    this.tool.deactivate();
    this.tool = t;
    t.activate();
    this.ui.hideChip();
    this.ui.refresh();
  }

  undo() {
    this.tool.cancel();
    this.ui.hideChip();
    this.history.undo();
  }

  redo() {
    this.tool.cancel();
    this.ui.hideChip();
    this.history.redo();
  }

  setStyle(patch: Partial<Style>) {
    this.activeStyle = { ...this.activeStyle, ...patch };
  }

  applyPlane(f: Frame) {
    this.run(new SetPlane(this.doc.activePlane, f));
  }

  setPreset(name: PresetName) {
    // Keep the current offset if we are already parallel to the preset; otherwise go to the origin.
    const p = presetFrame(name);
    const cur = this.doc.activePlane;
    const same = Math.abs(dot3(frameNormal(cur), frameNormal(p))) > 0.9999;
    this.applyPlane(same ? presetFrame(name) : p);
    this.ui.toast(`${name[0].toUpperCase()}${name.slice(1)} plane`);
  }

  leavePlaneMode() {
    if (this.tool.id !== 'plane') return;
    const back = this.prevTool && this.prevTool !== 'plane' ? this.prevTool : 'pen';
    this.setTool(back);
  }

  /**
   * Shortcut from drawing tools: press and hold on a face to put the plane on it.
   * Returns false (and changes nothing) if there is no face or the plane is already there.
   */
  planeFromHold(px: Vec2): boolean {
    const hit = this.view.pickFace(px);
    if (!hit) return false;
    const plane = this.tools.plane as PlaneTool;
    const pl = plane.facePlacement(hit.face, hit.p, hit.normal);
    if (!pl) return false;
    this.tool.cancel();
    this.view.clearPreview();
    this.overlay.clear();
    plane.place(pl, false);
    if (navigator.vibrate) navigator.vibrate(15);
    return true;
  }

  newSketch() {
    this.tool.cancel();
    this.doc.reset();
    this.history.clear();
    this.vp.viewIso();
  }
}
