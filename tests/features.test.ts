import { describe, it, expect } from 'vitest';
import { SketchDocument } from '../src/model/document';
import { History, AddEntities, ReplaceEntities, RemoveEntities } from '../src/commands/commands';
import { regenerate, featureFromRegion, regionInputs, migrateLegacy, featureEdges } from '../src/geom/features';
import { findRegions, regionAt } from '../src/geom/regions';
import { presetFrame } from '../src/geom/frame';
import { DEFAULT_STYLE, type Entity, type ExtrusionEntity } from '../src/model/types';
import type { Vec2 } from '../src/geom/vec';

const top = presetFrame('top');
const L = (id: string, a: Vec2, b: Vec2): Entity => ({ id, type: 'line', a, b, plane: top, layerId: 'l', style: DEFAULT_STYLE });

function setup() {
  const doc = new SketchDocument();
  const h = new History(doc);
  h.setRegenerator((d, changed) => {
    const r = regenerate(d.entities, changed);
    return r.after.length ? new ReplaceEntities(r.before, r.after) : null;
  });
  const lines = [L('a', [0, 0], [10, 0]), L('b', [10, 0], [10, 10]), L('c', [10, 10], [0, 10]), L('d', [0, 10], [0, 0])];
  h.execute(new AddEntities(lines));
  const r = regionAt(findRegions(regionInputs(lines, top)), [5, 5])!;
  const f = featureFromRegion({ id: 'f', layerId: 'l', style: DEFAULT_STYLE, plane: top }, r, 'add', { type: 'depth', d: 5 });
  h.execute(new AddEntities([f]));
  return { doc, h, lines };
}
const feat = (doc: SketchDocument) => doc.entities.get('f') as ExtrusionEntity;

describe('features follow their sketch', () => {
  it('moving a source line reshapes the feature, and undo restores both', () => {
    const { doc, h, lines } = setup();
    expect(feat(doc).loops[0].pts).toHaveLength(4);
    h.execute(new ReplaceEntities([lines[1], lines[2]], [L('b', [10, 0], [20, 10]), L('c', [20, 10], [0, 10])]));
    const xs = feat(doc).loops[0].pts.map((p) => p[0]);
    expect(Math.max(...xs)).toBeCloseTo(20);
    h.undo();
    expect(Math.max(...feat(doc).loops[0].pts.map((p) => p[0]))).toBeCloseTo(10);
    expect(doc.entities.get('b')).toEqual(lines[1]);
  });

  it('deleting a source keeps the last shape and marks it broken', () => {
    const { doc, h, lines } = setup();
    h.execute(new RemoveEntities([lines[0]]));
    expect(feat(doc).broken).toBe(true);
    expect(feat(doc).loops[0].pts).toHaveLength(4);
    h.undo();
    expect(feat(doc).broken).toBeUndefined();
  });

  it('replaced curves of a similar region are picked up (e.g. after trim)', () => {
    const { doc, h, lines } = setup();
    h.execute(new RemoveEntities([lines[0]]));
    h.execute(new AddEntities([L('a2', [0, 0], [10, 0])]));
    // a2 is not a source, so the feature stays broken until something re-resolves it...
    h.execute(new ReplaceEntities([doc.entities.get('b')!], [L('b', [10, 0], [10, 10])]));
    expect(feat(doc).broken).toBeUndefined();
    expect(feat(doc).sources).toContain('a2');
  });
});

describe('legacy files', () => {
  it('turns entity.extrude into a feature', () => {
    const rect = { id: 'r', type: 'polyline', closed: true, pts: [[0, 0], [10, 0], [10, 5], [0, 5]], plane: top, layerId: 'l', style: DEFAULT_STYLE, extrude: 7 } as unknown as Entity;
    let i = 0;
    const out = migrateLegacy(rect, () => `n${i++}`);
    expect(out).toHaveLength(2);
    expect('extrude' in out[0]).toBe(false);
    const f = out[1] as ExtrusionEntity;
    expect(f.type).toBe('extrusion');
    expect(f.sources).toEqual(['r']);
    expect(f.extent).toEqual({ type: 'depth', d: 7 });
    expect(featureEdges(f).length).toBeGreaterThan(2);
  });
});
