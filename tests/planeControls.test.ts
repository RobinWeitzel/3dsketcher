import { describe, it, expect } from 'vitest';
import { entityFaces, rayFaces, frameOnFace, frameThroughAxis, outlineHasEdge } from '../src/geom/faces';
import { snapHingeAngle, angleToContain, wrapPi } from '../src/geom/planeSnap';
import { presetFrame, frameNormal, rotateAboutLine, planeDistance, alignInPlane, flipFrame } from '../src/geom/frame';
import { DEFAULT_STYLE, type Entity } from '../src/model/types';
import { dot3, type Vec2, type Vec3 } from '../src/geom/vec';
import { featuresFromCurves } from '../src/geom/features';
import { evaluate, analyze } from '../src/geom/solid';

const top = presetFrame('top'); // ground, normal +Y, u = +X, v = -Z
const D = Math.PI / 180;

const rect = (pts: Vec2[]): Entity =>
  ({ id: 'r', type: 'polyline', closed: true, pts, plane: top, layerId: 'l', style: DEFAULT_STYLE });
const near = (a: Vec3, b: Vec3, tol = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) < tol);
const base = { id: 'f', layerId: 'l', style: DEFAULT_STYLE, plane: top };
/** Faces of extruded sketch curves, through the solid pipeline (adds only, no kernel needed). */
const solidFaces = (src: Entity, d: number) => {
  const f = featuresFromCurves([src], () => base, { type: 'depth', d });
  return analyze(evaluate(f, null).mesh).faces;
};

describe('faces', () => {
  const ccw: Vec2[] = [[0, 0], [10, 0], [10, 20], [0, 20]];

  it('a flat closed shape is one face', () => {
    const f = entityFaces(rect(ccw));
    expect(f.map((x) => x.kind)).toEqual(['profile']);
  });

  it('an extruded box has 6 flat faces with outward normals', () => {
    for (const pts of [ccw, [...ccw].reverse()]) {
      for (const h of [5, -5]) {
        const faces = solidFaces(rect(pts), h);
        expect(faces).toHaveLength(6);
        for (const f of faces) {
          const c = f.outline.reduce((s, p) => [s[0] + p[0], s[1] + p[1], s[2] + p[2]] as Vec3, [0, 0, 0] as Vec3).map((v) => v / f.outline.length) as Vec3;
          const centre: Vec3 = [5, h / 2, -10];
          expect(f.outward).toBe(true);
          expect(dot3([c[0] - centre[0], c[1] - centre[1], c[2] - centre[2]], f.normal)).toBeGreaterThan(0);
        }
      }
    }
  });

  it('a ray hits the nearest face', () => {
    const faces = solidFaces(rect(ccw), 5);
    const hit = rayFaces(faces, [5, 100, -10], [0, -1, 0]);
    expect(near(hit!.face.normal, [0, 1, 0])).toBe(true);
    expect(near(hit!.p, [5, 5, -10])).toBe(true);
  });

  it('plane on a side face: outward normal, origin on a corner', () => {
    const faces = solidFaces(rect(ccw), 5);
    const side = faces.find((f) => near(f.normal, [0, 0, 1]))!;
    const fr = frameOnFace(side, [1, 1, 0], [0, 0, 100]);
    expect(near(frameNormal(fr), [0, 0, 1])).toBe(true);
    expect(near(fr.origin, [0, 0, 0])).toBe(true);
  });

  it('open faces turn toward the camera', () => {
    const line: Entity = { id: 'l', type: 'line', a: [0, 0], b: [10, 0], plane: top, layerId: 'l', style: DEFAULT_STYLE };
    const [side] = solidFaces(line, 5);
    expect(side.outward).toBe(false);
    expect(frameNormal(frameOnFace(side, [5, 2, 0], [5, 2, 50]))[2]).toBeCloseTo(1);
    expect(frameNormal(frameOnFace(side, [5, 2, 0], [5, 2, -50]))[2]).toBeCloseTo(-1);
  });

  it('cylinder: tangent plane, and the plane through the axis', () => {
    const cyl: Entity = { id: 'c', type: 'circle', c: [0, 0], r: 10, plane: top, layerId: 'l', style: DEFAULT_STYLE };
    const faces = solidFaces(cyl, 20);
    const hit = rayFaces(faces, [100, 5, 0], [-1, 0, 0])!;
    expect(hit.face.kind).toBe('curved');
    const t = frameOnFace(hit.face, hit.p, [100, 5, 0], hit.normal);
    expect(frameNormal(t)[0]).toBeCloseTo(1, 1);
    expect(t.origin[1]).toBeCloseTo(0); // dropped to the base
    const ax = frameThroughAxis(hit.face, hit.p, [0, 5, 100])!;
    expect(Math.abs(frameNormal(ax)[2])).toBeCloseTo(1, 1);
    expect(planeDistance(ax, [0, 13, 0])).toBeCloseTo(0, 1);
  });

  it('finds which faces share an edge', () => {
    const faces = solidFaces(rect(ccw), 5);
    const shared = faces.filter((f) => outlineHasEdge(f.outline, [0, 0, 0], [10, 0, 0]));
    expect(shared).toHaveLength(2);
  });
});

describe('frame helpers', () => {
  it('rotating about a line keeps the line on the plane', () => {
    const p: Vec3 = [3, 0, -4], d: Vec3 = [1, 0, 0];
    const f = rotateAboutLine(top, p, d, 37 * D);
    expect(planeDistance(f, p)).toBeCloseTo(0);
    expect(planeDistance(f, [13, 0, -4])).toBeCloseTo(0);
    expect(dot3(frameNormal(f), [0, 1, 0])).toBeCloseTo(Math.cos(37 * D));
  });

  it('flip keeps the plane but reverses the normal', () => {
    const f = flipFrame(top);
    expect(near(frameNormal(f), [0, -1, 0])).toBe(true);
  });

  it('alignInPlane lines an axis up with a direction', () => {
    const f = alignInPlane(top, [1, 0, 1]);
    expect(Math.abs(dot3(f.x, [Math.SQRT1_2, 0, Math.SQRT1_2]))).toBeCloseTo(1);
    expect(near(frameNormal(f), [0, 1, 0])).toBe(true);
  });
});

describe('hinge snapping', () => {
  const n0: Vec3 = [0, 1, 0];
  const d: Vec3 = [1, 0, 0];
  const p: Vec3 = [0, 0, 0];

  it('snaps to angle steps', () => {
    const r = snapHingeAngle({ n0, p, d, angle: 22 * D, step: 15 * D, worldTol: 0 });
    expect(r.reason).toBe('step');
    expect(r.angle).toBeCloseTo(15 * D);
  });

  it('snaps to vertical near 90°', () => {
    const r = snapHingeAngle({ n0, p, d, angle: 88 * D, step: null });
    expect(r.reason).toBe('vertical');
    expect(Math.abs(wrapPi(r.angle))).toBeCloseTo(90 * D);
  });

  it('swings through a point', () => {
    const q: Vec3 = [5, 3, -4];
    const r = snapHingeAngle({ n0, p, d, angle: 20 * D, step: 15 * D, point: q });
    expect(r.reason).toBe('point');
    const f = rotateAboutLine(top, p, d, r.angle);
    expect(planeDistance(f, q)).toBeCloseTo(0);
  });

  it('a point on the hinge gives no answer', () => {
    expect(angleToContain(n0, p, d, [7, 0, 0])).toBeNull();
  });

  it('swings parallel to a face', () => {
    const fn: Vec3 = [0, Math.cos(30 * D), Math.sin(30 * D)];
    const r = snapHingeAngle({ n0, p, d, angle: 10 * D, step: null, faceNormal: fn });
    expect(r.reason).toBe('face');
    const f = rotateAboutLine(top, p, d, r.angle);
    expect(Math.abs(dot3(frameNormal(f), fn))).toBeCloseTo(1);
  });
});
