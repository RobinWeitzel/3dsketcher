import { h, button, icon } from './dom';
import type { App } from '../app';
import type { ChipAction, UiServices } from '../tools/tool';
import { fmt } from '../tools/tool';
import { SetLayers, RemoveEntities, Batch, SetNamedPlanes } from '../commands/commands';
import { newId, type Weight, type LineKind } from '../model/types';
import { frameNormal, planeDistance, presetFrame, type PresetName } from '../geom/frame';

const VIEW_LABEL = { hidden: 'hidden lines', shaded: 'shaded', wire: 'wireframe' } as const;

const COLORS = ['#1f2933', '#2563eb', '#dc2626', '#16a34a', '#ea580c', '#9333ea', '#0891b2', '#94a3b8'];

interface ToolDef { id: string; icon: string; key: string }
type RailEntry = ToolDef | { group: string; tools: ToolDef[] } | 'sep';

/** Tool rail layout. Groups show their last-used tool; tap again for the others. */
const RAIL: RailEntry[] = [
  { id: 'pen', icon: 'pen', key: 'P' },
  { group: 'shapes', tools: [
    { id: 'line', icon: 'line', key: 'L' },
    { id: 'rect', icon: 'rect', key: 'R' },
    { id: 'circle', icon: 'circle', key: 'C' },
    { id: 'arc', icon: 'arc', key: 'A' },
  ] },
  { id: 'select', icon: 'select', key: 'V' },
  { group: 'modify', tools: [
    { id: 'trim', icon: 'trim', key: 'T' },
    { id: 'fillet', icon: 'fillet', key: 'G' },
  ] },
  { id: 'extrude', icon: 'extrude', key: 'X' },
  { id: 'dimension', icon: 'dimension', key: 'D' },
  'sep',
  { id: 'eraser', icon: 'eraser', key: 'E' },
  { id: 'measure', icon: 'measure', key: 'M' },
  { id: 'plane', icon: 'plane', key: 'W' },
];

export class Ui implements UiServices {
  private root: HTMLElement;
  private rail: HTMLElement;
  private toolBtns = new Map<string, HTMLButtonElement>();
  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private topbar: HTMLElement;
  private topright: HTMLElement;
  private context: HTMLElement;
  private status: HTMLElement;
  private chipEl: HTMLElement;
  private toastEl: HTMLElement;
  private modpad: HTMLElement;
  private popover: HTMLElement | null = null;
  private chipTimer = 0;
  private toastTimer = 0;
  private styleBtn!: HTMLButtonElement;
  private snapBtn!: HTMLButtonElement;
  private gridBtn!: HTMLButtonElement;
  private orthoBtn!: HTMLButtonElement;
  private viewBtn!: HTMLButtonElement;
  private planeBtns = new Map<string, HTMLButtonElement>();

  constructor(private app: App, mount: HTMLElement) {
    this.root = mount;
    this.rail = h('div', { class: 'panel rail' });
    this.topbar = h('div', { class: 'panel topbar' });
    this.topright = h('div', { class: 'panel topright' });
    this.context = h('div', { class: 'panel context' });
    this.status = h('div', { class: 'status' });
    this.chipEl = h('div', { class: 'panel chip hidden' });
    this.toastEl = h('div', { class: 'toast hidden' });
    this.modpad = h('div', { class: 'panel modpad' }, icon('hand', 26), h('span', {}, 'Hold:\nno snap'));
    this.root.append(this.rail, this.topbar, this.topright, this.context, this.status, this.chipEl, this.toastEl, this.modpad);
    this.buildRail();
    this.buildTopbar();
    this.buildTopright();
    this.setupModpad();

    document.addEventListener('pointerdown', (e) => {
      if (this.popover && !this.popover.contains(e.target as Node)) this.closePopover();
    }, true);

    app.history.onChange(() => this.refresh());
    app.doc.subscribe((c) => { if (c.type !== 'entities') this.refresh(); });
    this.refresh();
  }

  // ── Layout pieces ─────────────────────────────────────────

  private groupCurrent = new Map<string, ToolDef>();
  private groupBtns = new Map<string, { btn: HTMLButtonElement; tools: ToolDef[] }>();

  private buildRail() {
    for (const entry of RAIL) {
      if (entry === 'sep') { this.rail.append(h('div', { class: 'sep' })); continue; }
      if ('group' in entry) {
        this.groupCurrent.set(entry.group, entry.tools[0]);
        const b = button({ icon: entry.tools[0].icon, title: entry.tools.map((t) => this.app.tools[t.id].name).join(' / '), cls: 'group', onTap: () => {
          const cur = this.groupCurrent.get(entry.group)!;
          if (entry.tools.some((t) => t.id === this.app.tool.id)) this.openFlyout(b, entry.group, entry.tools);
          else this.app.setTool(cur.id);
        } });
        this.groupBtns.set(entry.group, { btn: b, tools: entry.tools });
        this.rail.append(b);
        continue;
      }
      const tool = this.app.tools[entry.id];
      const b = button({ icon: entry.icon, title: `${tool.name} (${entry.key})`, onTap: () => this.app.setTool(entry.id) });
      this.toolBtns.set(entry.id, b);
      this.rail.append(b);
    }
    this.rail.append(h('div', { class: 'sep' }));
    this.undoBtn = button({ icon: 'undo', title: 'Undo (two-finger tap)', onTap: () => this.app.undo() });
    this.redoBtn = button({ icon: 'redo', title: 'Redo (three-finger tap)', onTap: () => this.app.redo() });
    this.rail.append(this.undoBtn, this.redoBtn);
  }

  /** Horizontal fly-out next to a group button listing its tools. */
  private openFlyout(anchor: HTMLElement, group: string, tools: ToolDef[]) {
    this.closePopover();
    const box = h('div', { class: 'panel flyout' });
    for (const t of tools) {
      const b = button({ icon: t.icon, title: `${this.app.tools[t.id].name} (${t.key})`, onTap: () => {
        this.groupCurrent.set(group, t);
        this.app.setTool(t.id);
        this.closePopover();
      } });
      b.classList.toggle('active', this.app.tool.id === t.id);
      box.append(b);
    }
    this.root.append(box);
    const r = anchor.getBoundingClientRect();
    const left = this.app.doc.settings.handedness === 'right';
    box.style.top = `${r.top - 5}px`;
    if (left) box.style.left = `${r.right + 14}px`;
    else box.style.left = `${r.left - 14 - box.offsetWidth}px`;
    this.popover = box;
  }

  /** Called when a tool becomes active, so its group shows it. */
  noteTool(id: string) {
    for (const [g, { btn, tools }] of this.groupBtns) {
      const t = tools.find((x) => x.id === id);
      if (t) {
        this.groupCurrent.set(g, t);
        btn.replaceChildren(icon(t.icon));
      }
    }
  }

  private buildTopbar() {
    const presets: [PresetName, string, string][] = [['top', 'Top', 'Top plane (ground)'], ['front', 'Front', 'Front plane'], ['right', 'Right', 'Right plane']];
    for (const [name, label, title] of presets) {
      const b = button({ text: label, title, cls: 'plane-btn', onTap: () => this.app.setPreset(name) });
      this.planeBtns.set(name, b);
      this.topbar.append(b);
    }
    this.topbar.append(
      button({ icon: 'offset', title: 'Offset plane by a distance', onTap: () => this.app.offsetPlanePrompt() }),
      button({ icon: 'rotate', title: 'Rotate plane', onTap: (e) => this.openRotate(e.currentTarget as HTMLElement) }),
      button({ icon: 'bookmark', title: 'Saved planes', onTap: (e) => this.openPlanes(e.currentTarget as HTMLElement) }),
      h('div', { class: 'sep' }),
      button({ icon: 'lookAt', title: 'Look straight at the plane', onTap: () => this.app.vp.lookAtPlane(this.app.doc.activePlane) }),
      button({ icon: 'iso', title: '3D view', onTap: () => this.app.vp.viewIso() }),
    );
    this.orthoBtn = button({ icon: 'ortho', title: 'Orthographic / perspective', onTap: () => { this.app.vp.setOrtho(!this.app.vp.isOrtho); this.refresh(); } });
    this.viewBtn = button({ icon: 'solid', title: 'View style', onTap: () => {
      const order = ['hidden', 'shaded', 'wire'] as const;
      const next = order[(order.indexOf(this.app.doc.settings.viewStyle) + 1) % order.length];
      this.app.doc.updateSettings({ viewStyle: next });
      this.toast(`View: ${VIEW_LABEL[next]}`);
    } });
    this.topbar.append(this.orthoBtn, this.viewBtn);
  }

  private buildTopright() {
    this.snapBtn = button({ icon: 'magnet', title: 'Snapping', onTap: () => this.app.doc.updateSettings({ snapEnabled: !this.app.doc.settings.snapEnabled }) });
    this.gridBtn = button({ icon: 'grid', title: 'Snap to grid', onTap: () => this.app.doc.updateSettings({ gridSnap: !this.app.doc.settings.gridSnap }) });
    this.styleBtn = button({ icon: 'palette', title: 'Line style', onTap: (e) => this.openStyle(e.currentTarget as HTMLElement) });
    this.topright.append(
      this.snapBtn, this.gridBtn, this.styleBtn, h('div', { class: 'sep' }),
      button({ icon: 'layers', title: 'Layers', onTap: (e) => this.openLayers(e.currentTarget as HTMLElement) }),
      button({ icon: 'menu', title: 'Menu', onTap: (e) => this.openMenu(e.currentTarget as HTMLElement) }),
    );
  }

  /** Thumb pad: hold with the non-drawing hand to suspend snapping. */
  private setupModpad() {
    const ids = new Set<number>();
    const upd = () => { this.app.setSnapHeld('pad', ids.size > 0); this.modpad.classList.toggle('held', ids.size > 0); };
    this.modpad.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); ids.add(e.pointerId); this.modpad.setPointerCapture(e.pointerId); upd(); });
    const end = (e: PointerEvent) => { ids.delete(e.pointerId); upd(); };
    this.modpad.addEventListener('pointerup', end);
    this.modpad.addEventListener('pointercancel', end);
  }

  // ── Refresh ───────────────────────────────────────────────

  refresh() {
    const app = this.app;
    const s = app.doc.settings;
    const left = s.handedness === 'right';
    this.rail.className = `panel rail ${left ? 'left' : 'right'}`;
    this.modpad.className = `panel modpad ${left ? 'left' : 'right'}${app.snapHeld ? ' held' : ''}`;
    this.root.classList.toggle('left-handed', !left);
    for (const [id, b] of this.toolBtns) b.classList.toggle('active', app.tool.id === id);
    this.noteTool(app.tool.id);
    for (const { btn, tools } of this.groupBtns.values()) btn.classList.toggle('active', tools.some((t) => t.id === app.tool.id));
    this.viewBtn.title = `View: ${VIEW_LABEL[s.viewStyle]}`;
    this.undoBtn.disabled = !app.history.canUndo;
    this.redoBtn.disabled = !app.history.canRedo;
    this.snapBtn.classList.toggle('active', s.snapEnabled);
    this.gridBtn.classList.toggle('active', s.gridSnap && s.snapEnabled);
    this.gridBtn.disabled = !s.snapEnabled;
    this.orthoBtn.classList.toggle('active', app.vp.isOrtho);
    for (const [name, b] of this.planeBtns) {
      const p = presetFrame(name as PresetName);
      const n = frameNormal(app.doc.activePlane), pn = frameNormal(p);
      const same = Math.abs(n[0] * pn[0] + n[1] * pn[1] + n[2] * pn[2]) > 0.9999;
      b.classList.toggle('active', same);
    }
    const st = app.activeStyle;
    this.styleBtn.style.color = st.color;
    this.refreshContext();
    this.refreshStatus();
  }

  refreshStatus() {
    const f = this.app.doc.activePlane;
    const named = this.app.doc.planes.find((p) => sameFrame(p.frame, f));
    let planeText = named ? named.name : '';
    if (!planeText) {
      for (const n of ['top', 'front', 'right'] as PresetName[]) {
        const p = presetFrame(n);
        const pn = frameNormal(p), fn = frameNormal(f);
        if (Math.abs(pn[0] * fn[0] + pn[1] * fn[1] + pn[2] * fn[2]) > 0.9999) {
          const off = planeDistance(p, f.origin);
          planeText = `${n[0].toUpperCase()}${n.slice(1)}${Math.abs(off) > 1e-6 ? ` ${off > 0 ? '+' : '−'} ${fmt(Math.abs(off))}` : ''}`;
        }
      }
    }
    if (!planeText) planeText = 'Custom plane';
    this.status.textContent = `${planeText}  ·  ${this.app.tool.hint()}`;
  }

  refreshContext() {
    this.context.innerHTML = '';
    const t = this.app.tool;
    const btns = t.contextButtons?.() ?? [];
    for (const b of btns) {
      const el = button({ icon: b.icon, text: b.label, title: b.label, onTap: () => { b.run(); this.refresh(); } });
      el.classList.toggle('active', !!b.active);
      this.context.append(el);
    }
    if (t.id === 'pen') {
      const on = this.app.doc.settings.recognize;
      const el = button({ text: on ? 'Shapes: on' : 'Shapes: off', title: 'Turn shape detection on or off', onTap: () => this.app.doc.updateSettings({ recognize: !on }) });
      el.classList.toggle('active', on);
      this.context.append(el);
    }
    this.refreshStatus();
  }

  // ── Popovers ──────────────────────────────────────────────

  private openPopover(anchor: HTMLElement, content: HTMLElement) {
    this.closePopover();
    const p = h('div', { class: 'panel popover' }, content);
    this.root.append(p);
    const r = anchor.getBoundingClientRect();
    const pw = Math.max(p.offsetWidth, 220);
    let x = Math.min(window.innerWidth - pw - 8, Math.max(8, r.left + r.width / 2 - pw / 2));
    p.style.left = `${x}px`;
    p.style.top = `${r.bottom + 8}px`;
    p.style.maxHeight = `${window.innerHeight - r.bottom - 24}px`;
    p.style.overflowY = 'auto';
    this.popover = p;
  }

  closePopover() {
    this.popover?.remove();
    this.popover = null;
  }

  private item(label: string, iconName: string | null, run: () => void, active = false): HTMLElement {
    const b = h('button', { class: `item${active ? ' active' : ''}` }, iconName ? icon(iconName, 20) : null, h('span', {}, label));
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); run(); });
    return b;
  }

  private seg<T>(options: [T, string][], value: T, set: (v: T) => void): HTMLElement {
    const box = h('div', { class: 'seg' });
    for (const [v, label] of options) {
      const b = h('button', { class: v === value ? 'active' : '' }, label);
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); set(v); });
      box.append(b);
    }
    return box;
  }

  private openStyle(anchor: HTMLElement) {
    const build = () => {
      const st = this.app.activeStyle;
      const box = h('div', {});
      box.append(h('h4', {}, 'Line type'));
      box.append(h('div', { class: 'row' }, this.seg<LineKind>([['solid', 'Solid'], ['construction', 'Construction'], ['center', 'Center']], st.kind, (v) => { this.app.setStyle({ kind: v }); rebuild(); })));
      box.append(h('h4', {}, 'Weight'));
      box.append(h('div', { class: 'row' }, this.seg<Weight>([[1, 'Thin'], [2, 'Medium'], [3, 'Bold']], st.weight, (v) => { this.app.setStyle({ weight: v }); rebuild(); })));
      box.append(h('h4', {}, 'Color'));
      const row = h('div', { class: 'row' });
      for (const c of COLORS) {
        const sw = h('button', { class: `swatch${c === st.color ? ' active' : ''}`, style: { background: c } });
        sw.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.app.setStyle({ color: c }); rebuild(); });
        row.append(sw);
      }
      box.append(row);
      return box;
    };
    const rebuild = () => { if (this.popover) { this.popover.innerHTML = ''; this.popover.append(build()); } this.refresh(); };
    this.openPopover(anchor, build());
  }

  private openRotate(anchor: HTMLElement) {
    const app = this.app;
    const box = h('div', {});
    box.append(h('h4', {}, 'Rotate plane about its'));
    const rows: [string, 'x' | 'y' | 'n', string][] = [['Red axis (u)', 'x', '#dc2626'], ['Green axis (v)', 'y', '#16a34a'], ['Normal', 'n', '#2563eb']];
    for (const [label, axis, color] of rows) {
      const r = h('div', { class: 'num' }, h('span', { style: { color } }, label));
      for (const deg of [-90, -15, 15, 90]) {
        const b = button({ text: `${deg > 0 ? '+' : ''}${deg}°`, title: `${deg}°`, onTap: () => app.rotatePlane(axis, deg) });
        r.append(b);
      }
      box.append(r);
    }
    box.append(h('div', { class: 'row' }, button({ text: 'Custom angle…', title: 'Custom angle', onTap: async () => {
      this.closePopover();
      const v = await this.askNumber('Rotate about red axis', 30, '°');
      if (v != null) app.rotatePlane('x', v);
    } })));
    this.openPopover(anchor, box);
  }

  private openPlanes(anchor: HTMLElement) {
    const app = this.app;
    const build = () => {
      const box = h('div', {});
      box.append(h('h4', {}, 'Saved planes'));
      if (!app.doc.planes.length) box.append(h('div', { class: 'num' }, h('span', { style: { color: 'var(--muted)' } }, 'No saved planes yet')));
      for (const p of app.doc.planes) {
        const row = h('div', { class: 'layer-row' + (sameFrame(p.frame, app.doc.activePlane) ? ' active' : '') });
        const name = h('div', { class: 'name' }, p.name);
        name.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); app.applyPlane(p.frame); rebuild(); });
        row.append(name, button({ icon: 'trash', title: 'Delete', onTap: () => {
          app.run(new SetNamedPlanes(app.doc.planes, app.doc.planes.filter((q) => q.id !== p.id)));
          rebuild();
        } }));
        box.append(row);
      }
      box.append(this.item('Save current plane…', 'plus', async () => {
        this.closePopover();
        const name = window.prompt('Name for this plane', `Plane ${app.doc.planes.length + 1}`);
        if (!name) return;
        app.run(new SetNamedPlanes(app.doc.planes, [...app.doc.planes, { id: newId('p'), name, frame: app.doc.activePlane }]));
        this.toast(`Saved “${name}”`);
      }));
      return box;
    };
    const rebuild = () => { if (this.popover) { this.popover.innerHTML = ''; this.popover.append(build()); } };
    this.openPopover(anchor, build());
  }

  private openLayers(anchor: HTMLElement) {
    const app = this.app;
    const build = () => {
      const doc = app.doc;
      const box = h('div', {});
      box.append(h('h4', {}, 'Layers'));
      const snapshot = () => ({ layers: doc.layers.map((l) => ({ ...l })), active: doc.activeLayerId });
      for (const l of doc.layers) {
        const row = h('div', { class: `layer-row${l.id === doc.activeLayerId ? ' active' : ''}` });
        const name = h('div', { class: 'name' }, l.name);
        name.addEventListener('pointerdown', (e) => {
          e.preventDefault(); e.stopPropagation();
          if (l.id === doc.activeLayerId) {
            const n = window.prompt('Rename layer', l.name);
            if (n) app.run(new SetLayers(snapshot(), { layers: doc.layers.map((x) => (x.id === l.id ? { ...x, name: n } : { ...x })), active: doc.activeLayerId }));
          } else {
            app.run(new SetLayers(snapshot(), { layers: snapshot().layers, active: l.id }));
          }
          rebuild();
        });
        const vis = button({ icon: l.visible ? 'eye' : 'eyeOff', title: 'Show/hide', onTap: () => {
          app.run(new SetLayers(snapshot(), { layers: doc.layers.map((x) => (x.id === l.id ? { ...x, visible: !x.visible } : { ...x })), active: doc.activeLayerId }));
          rebuild();
        } });
        row.append(name, vis);
        if (doc.layers.length > 1) {
          row.append(button({ icon: 'trash', title: 'Delete layer', onTap: () => {
            this.closePopover();
            this.confirm(`Delete “${l.name}” and its lines?`, 'Delete', () => {
              const rest = doc.layers.filter((x) => x.id !== l.id);
              const ents = [...doc.entities.values()].filter((e) => e.layerId === l.id);
              app.run(new Batch('Delete layer', [
                new RemoveEntities(ents),
                new SetLayers(snapshot(), { layers: rest.map((x) => ({ ...x })), active: doc.activeLayerId === l.id ? rest[0].id : doc.activeLayerId }),
              ]));
            });
          } }));
        }
        box.append(row);
      }
      box.append(this.item('New layer', 'plus', () => {
        const layer = { id: newId('l'), name: `Layer ${doc.layers.length + 1}`, visible: true };
        app.run(new SetLayers(snapshot(), { layers: [...snapshot().layers, layer], active: layer.id }));
        rebuild();
      }));
      return box;
    };
    const rebuild = () => { if (this.popover) { this.popover.innerHTML = ''; this.popover.append(build()); } };
    this.openPopover(anchor, build());
  }

  private openMenu(anchor: HTMLElement) {
    const app = this.app;
    const build = () => {
      const s = app.doc.settings;
      const box = h('div', {});
      box.append(
        this.item('New sketch', 'filePlus', () => { this.closePopover(); this.confirm('Start a new sketch? Unsaved work is lost.', 'New sketch', () => app.newSketch()); }),
        this.item('Open…', 'open', () => { this.closePopover(); void app.storage.openFile(); }),
        this.item('Save', 'save', () => { this.closePopover(); app.storage.saveFile(); }),
        h('h4', {}, 'Export'),
        this.item('DXF – 3D model', 'download', () => { this.closePopover(); app.exporter.dxf3D(); }),
        this.item('DXF – work plane (2D)', 'download', () => { this.closePopover(); app.exporter.dxfPlane(); }),
        this.item('SVG – current view', 'image', () => { this.closePopover(); app.exporter.svg(); }),
        this.item('PNG – current view', 'image', () => { this.closePopover(); void app.exporter.png(); }),
        this.item('OBJ – lines', 'download', () => { this.closePopover(); app.storage.exportObj(); }),
        h('h4', {}, 'View style'),
        h('div', { class: 'row' }, this.seg<'hidden' | 'shaded' | 'wire'>([['hidden', 'Hidden lines'], ['shaded', 'Shaded'], ['wire', 'Wire']], s.viewStyle, (v) => { app.doc.updateSettings({ viewStyle: v }); rebuild(); })),
        h('h4', {}, 'Grid step'),
        h('div', { class: 'row' }, this.seg<number>([[1, '1'], [5, '5'], [10, '10'], [25, '25'], [50, '50 mm']], s.gridStep, (v) => { app.doc.updateSettings({ gridStep: v }); rebuild(); })),
        h('h4', {}, 'Angle snap'),
        h('div', { class: 'row' }, this.seg<number>([[5, '5°'], [15, '15°'], [30, '30°'], [45, '45°']], s.angleStep, (v) => { app.doc.updateSettings({ angleStep: v }); rebuild(); })),
        h('h4', {}, 'Drawing hand'),
        h('div', { class: 'row' }, this.seg<'right' | 'left'>([['right', 'Right'], ['left', 'Left']], s.handedness, (v) => { app.doc.updateSettings({ handedness: v }); rebuild(); })),
        h('h4', {}, 'Gestures'),
        h('div', { class: 'num' }, h('span', { style: { color: 'var(--muted)', fontSize: '13px', lineHeight: '1.5' } },
          '1 finger: orbit · 2 fingers: pan/zoom · 2-finger tap: undo · 3-finger tap: redo · hold a finger still while drawing: no snapping')),
      );
      return box;
    };
    const rebuild = () => { if (this.popover) { this.popover.innerHTML = ''; this.popover.append(build()); } };
    this.openPopover(anchor, build());
  }

  // ── UiServices ────────────────────────────────────────────

  chip(text: string, actions: ChipAction[] = [], timeoutMs = 4000) {
    clearTimeout(this.chipTimer);
    this.chipEl.innerHTML = '';
    this.chipEl.append(h('span', {}, text));
    for (const a of actions) {
      const b = h('button', { class: a.primary ? 'primary' : '' }, a.label);
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); a.run(); });
      this.chipEl.append(b);
    }
    this.chipEl.classList.remove('hidden');
    if (timeoutMs > 0) this.chipTimer = window.setTimeout(() => this.hideChip(), timeoutMs);
  }

  hideChip() {
    clearTimeout(this.chipTimer);
    this.chipEl.classList.add('hidden');
  }

  toast(text: string) {
    clearTimeout(this.toastTimer);
    this.toastEl.textContent = text;
    this.toastEl.classList.remove('hidden');
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.add('hidden'), 2200);
  }

  askNumber(title: string, initial: number, unit = 'mm'): Promise<number | null> {
    return new Promise((resolve) => {
      let text = '';
      const display = h('div', { class: 'display' });
      const render = () => {
        display.innerHTML = '';
        display.append(text || String(initial), h('small', {}, unit));
        display.style.color = text ? '' : 'var(--muted)';
      };
      const backdrop = h('div', { class: 'modal-backdrop' });
      const done = (v: number | null) => { backdrop.remove(); window.removeEventListener('keydown', onKey, true); resolve(v); };
      const press = (k: string) => {
        if (k === 'ok') {
          const v = text ? parseFloat(text) : initial;
          done(Number.isFinite(v) ? v : null);
          return;
        }
        if (k === 'cancel') { done(null); return; }
        if (k === '⌫') text = text.slice(0, -1);
        else if (k === '±') text = text.startsWith('-') ? text.slice(1) : `-${text}`;
        else if (k === '.' && text.includes('.')) return;
        else text += k;
        render();
      };
      const keys = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '±', '0', '.', 'cancel', '⌫', 'ok'];
      const grid = h('div', { class: 'keys' });
      for (const k of keys) {
        const b = h('button', { class: k === 'ok' ? 'ok' : k === 'cancel' ? 'cancel' : '' }, k === 'ok' ? 'OK' : k === 'cancel' ? 'Cancel' : k);
        b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); press(k); });
        grid.append(b);
      }
      const onKey = (e: KeyboardEvent) => {
        e.stopPropagation();
        if (/^[0-9.]$/.test(e.key)) press(e.key);
        else if (e.key === '-') press('±');
        else if (e.key === 'Backspace') press('⌫');
        else if (e.key === 'Enter') press('ok');
        else if (e.key === 'Escape') press('cancel');
      };
      window.addEventListener('keydown', onKey, true);
      const pad = h('div', { class: 'panel keypad' }, h('h3', {}, title), display, grid);
      backdrop.append(pad);
      backdrop.addEventListener('pointerdown', (e) => { if (e.target === backdrop) done(null); });
      document.body.append(backdrop);
      render();
    });
  }

  confirm(message: string, okLabel: string, onOk: () => void) {
    const backdrop = h('div', { class: 'modal-backdrop' });
    const ok = h('button', { class: 'danger' }, okLabel);
    const cancel = h('button', { class: 'plain' }, 'Cancel');
    ok.addEventListener('click', () => { backdrop.remove(); onOk(); });
    cancel.addEventListener('click', () => backdrop.remove());
    backdrop.append(h('div', { class: 'panel confirm' }, h('p', {}, message), ok, cancel));
    const opened = performance.now();
    backdrop.addEventListener('pointerdown', (e) => { if (e.target === backdrop && performance.now() - opened > 300) backdrop.remove(); });
    document.body.append(backdrop);
  }
}

function sameFrame(a: { origin: number[]; x: number[]; y: number[] }, b: { origin: number[]; x: number[]; y: number[] }) {
  const c = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-6;
  return c(a.origin, b.origin) && c(a.x, b.x) && c(a.y, b.y);
}
