import type { Entity, Layer, NamedPlane, Settings } from './types';
import { DEFAULT_SETTINGS, newId } from './types';
import { Frame, presetFrame, cloneFrame } from '../geom/frame';

export type Change =
  | { type: 'entities'; added: Entity[]; removed: Entity[]; updated: Entity[] }
  | { type: 'plane' }
  | { type: 'layers' }
  | { type: 'planes' }
  | { type: 'settings' }
  | { type: 'reset' };

/**
 * The single source of truth for a sketch. Rendering and tools read from
 * it; only commands (see commands/) mutate it so undo/redo covers everything.
 */
export class SketchDocument {
  entities = new Map<string, Entity>();
  layers: Layer[] = [];
  activeLayerId = '';
  planes: NamedPlane[] = [];
  activePlane: Frame = presetFrame('top');
  settings: Settings = { ...DEFAULT_SETTINGS };

  private listeners = new Set<(c: Change) => void>();

  constructor() {
    this.reset();
  }

  reset(): void {
    this.entities.clear();
    const layer: Layer = { id: newId('l'), name: 'Layer 1', visible: true };
    this.layers = [layer];
    this.activeLayerId = layer.id;
    this.planes = [];
    this.activePlane = presetFrame('top');
    this.emit({ type: 'reset' });
  }

  subscribe(fn: (c: Change) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(c: Change): void {
    for (const fn of this.listeners) fn(c);
  }

  // ── Queries ─────────────────────────────────────────────────

  layer(id: string): Layer | undefined {
    return this.layers.find((l) => l.id === id);
  }

  isVisible(e: Entity): boolean {
    return this.layer(e.layerId)?.visible !== false;
  }

  visibleEntities(): Entity[] {
    const hidden = new Set(this.layers.filter((l) => !l.visible).map((l) => l.id));
    const out: Entity[] = [];
    for (const e of this.entities.values()) if (!hidden.has(e.layerId)) out.push(e);
    return out;
  }

  // ── Raw mutators: call only from commands ──────────────────

  _addEntities(list: Entity[]): void {
    for (const e of list) this.entities.set(e.id, e);
    this.emit({ type: 'entities', added: list, removed: [], updated: [] });
  }

  _removeEntities(list: Entity[]): void {
    for (const e of list) this.entities.delete(e.id);
    this.emit({ type: 'entities', added: [], removed: list, updated: [] });
  }

  _updateEntities(list: Entity[]): void {
    for (const e of list) this.entities.set(e.id, e);
    this.emit({ type: 'entities', added: [], removed: [], updated: list });
  }

  _setPlane(f: Frame): void {
    this.activePlane = cloneFrame(f);
    this.emit({ type: 'plane' });
  }

  _setLayers(layers: Layer[], activeLayerId: string): void {
    this.layers = layers.map((l) => ({ ...l }));
    this.activeLayerId = activeLayerId;
    this.emit({ type: 'layers' });
  }

  _setPlanes(planes: NamedPlane[]): void {
    this.planes = planes.map((p) => ({ ...p, frame: cloneFrame(p.frame) }));
    this.emit({ type: 'planes' });
  }

  // Settings are view preferences, not undoable.
  updateSettings(patch: Partial<Settings>): void {
    this.settings = { ...this.settings, ...patch };
    this.emit({ type: 'settings' });
  }
}
