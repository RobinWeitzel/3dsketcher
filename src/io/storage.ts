import type { App } from '../app';
import type { Entity, Layer, NamedPlane, Settings } from '../model/types';
import { DEFAULT_SETTINGS, newId } from '../model/types';
import { migrateLegacy } from '../geom/features';
import type { Frame } from '../geom/frame';
import { entityPolylines } from '../view/entityView';

const KEY = '3dsketcher.v2';

export interface SketchFile {
  format: '3dsketcher';
  version: 2;
  units: 'mm';
  entities: Entity[];
  layers: Layer[];
  activeLayerId: string;
  planes: NamedPlane[];
  activePlane: Frame;
  settings: Settings;
  camera?: ReturnType<App['vp']['serializeCamera']>;
}

export class Storage {
  private timer = 0;

  constructor(private app: App) {
    app.history.onChange(() => this.scheduleSave());
    app.doc.subscribe((c) => { if (c.type === 'settings') this.scheduleSave(); });
    window.addEventListener('pagehide', () => this.saveLocal());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.saveLocal(); });
  }

  serialize(): SketchFile {
    const d = this.app.doc;
    return {
      format: '3dsketcher', version: 2, units: 'mm',
      entities: [...d.entities.values()],
      layers: d.layers, activeLayerId: d.activeLayerId,
      planes: d.planes, activePlane: d.activePlane,
      settings: d.settings,
      camera: this.app.vp.serializeCamera(),
    };
  }

  load(data: unknown): boolean {
    const f = data as SketchFile;
    if (!f || f.format !== '3dsketcher' || f.version !== 2) return false;
    const d = this.app.doc;
    this.app.tool.cancel();
    d.entities.clear();
    // Older files stored extrusions on the profile itself.
    for (const e of f.entities) for (const x of migrateLegacy(e, () => newId())) d.entities.set(x.id, x);
    d.layers = f.layers?.length ? f.layers : d.layers;
    d.activeLayerId = d.layers.some((l) => l.id === f.activeLayerId) ? f.activeLayerId : d.layers[0].id;
    d.planes = f.planes ?? [];
    if (f.activePlane) d.activePlane = f.activePlane;
    d.settings = { ...DEFAULT_SETTINGS, ...f.settings };
    d.emit({ type: 'reset' });
    d.emit({ type: 'settings' });
    this.app.history.clear();
    if (f.camera) this.app.vp.restoreCamera(f.camera);
    return true;
  }

  private scheduleSave() {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.saveLocal(), 400);
  }

  saveLocal() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.serialize()));
    } catch {
      /* storage full or unavailable */
    }
  }

  loadLocal(): boolean {
    try {
      const s = localStorage.getItem(KEY);
      return s ? this.load(JSON.parse(s)) : false;
    } catch {
      return false;
    }
  }

  saveFile() {
    const blob = new Blob([JSON.stringify(this.serialize(), null, 1)], { type: 'application/json' });
    download(blob, `sketch-${stamp()}.3dsketch.json`);
    this.app.ui.toast('Saved');
  }

  openFile(): Promise<void> {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.onchange = async () => {
        const file = input.files?.[0];
        if (file) {
          try {
            const ok = this.load(JSON.parse(await file.text()));
            this.app.ui.toast(ok ? `Opened ${file.name}` : 'Not a 3D Sketcher file (only the new format is supported)');
          } catch {
            this.app.ui.toast('Could not read that file');
          }
        }
        resolve();
      };
      input.click();
    });
  }

  /** OBJ with polylines (`l` records): imports as wire geometry in most tools. */
  exportObj() {
    const lines: string[] = ['# 3D Sketcher export, units: mm'];
    let v = 1;
    // Solid faces (Y up, as in the app).
    const solid = this.app.solid;
    solid.rebuild();
    const m = solid.mesh;
    if (m.tris.length) {
      lines.push('o solid');
      for (let i = 0; i < m.pos.length; i += 3) lines.push(`v ${m.pos[i].toFixed(4)} ${m.pos[i + 1].toFixed(4)} ${m.pos[i + 2].toFixed(4)}`);
      for (let i = 0; i < m.tris.length; i += 3) lines.push(`f ${m.tris[i] + v} ${m.tris[i + 1] + v} ${m.tris[i + 2] + v}`);
      v += m.pos.length / 3;
    }
    for (const e of this.app.doc.visibleEntities()) {
      if (e.type === 'extrusion' || this.app.view.isConsumed(e.id)) continue;
      lines.push(`o ${e.type}_${e.id}`);
      for (const pts of entityPolylines(e)) {
        for (const p of pts) lines.push(`v ${p[0].toFixed(4)} ${p[1].toFixed(4)} ${p[2].toFixed(4)}`);
        lines.push(`l ${pts.map((_, i) => v + i).join(' ')}`);
        v += pts.length;
      }
    }
    download(new Blob([lines.join('\n')], { type: 'application/octet-stream' }), `sketch-${stamp()}.obj`);
  }
}

function stamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
