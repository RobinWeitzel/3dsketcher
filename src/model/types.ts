import type { Vec2 } from '../geom/vec';
import type { Frame } from '../geom/frame';

export type LineKind = 'solid' | 'construction';
export type Weight = 1 | 2 | 3;

export interface Style {
  kind: LineKind;
  weight: Weight;
  color: string;
}

interface Base {
  id: string;
  layerId: string;
  /** Work plane the 2D parameters are expressed in. */
  plane: Frame;
  style: Style;
}

export interface LineEntity extends Base { type: 'line'; a: Vec2; b: Vec2 }
export interface PolylineEntity extends Base { type: 'polyline'; pts: Vec2[]; closed: boolean }
export interface CircleEntity extends Base { type: 'circle'; c: Vec2; r: number }
/** Arc runs counter-clockwise from `start` to `end` (radians, in plane coords). */
export interface ArcEntity extends Base { type: 'arc'; c: Vec2; r: number; start: number; end: number }
/** Smooth curve through `pts` (centripetal Catmull–Rom). */
export interface SplineEntity extends Base { type: 'spline'; pts: Vec2[]; closed: boolean }
/** Raw ink, lightly smoothed. Only on explicit request. */
export interface FreehandEntity extends Base { type: 'freehand'; pts: Vec2[] }

export type Entity =
  | LineEntity
  | PolylineEntity
  | CircleEntity
  | ArcEntity
  | SplineEntity
  | FreehandEntity;

export type EntityType = Entity['type'];

/** Shape without identity/placement — what recognisers and tools produce. */
export type Shape =
  | Omit<LineEntity, keyof Base>
  | Omit<PolylineEntity, keyof Base>
  | Omit<CircleEntity, keyof Base>
  | Omit<ArcEntity, keyof Base>
  | Omit<SplineEntity, keyof Base>
  | Omit<FreehandEntity, keyof Base>;

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
}

export interface NamedPlane {
  id: string;
  name: string;
  frame: Frame;
}

export interface Settings {
  /** Grid spacing in mm. */
  gridStep: number;
  /** Angle snap increment in degrees. */
  angleStep: number;
  snapEnabled: boolean;
  gridSnap: boolean;
  recognize: boolean;
  handedness: 'right' | 'left';
}

export const DEFAULT_SETTINGS: Settings = {
  gridStep: 10,
  angleStep: 15,
  snapEnabled: true,
  gridSnap: true,
  recognize: true,
  handedness: 'right',
};

export const DEFAULT_STYLE: Style = { kind: 'solid', weight: 2, color: '#1f2933' };

let counter = 0;
export function newId(prefix = 'e'): string {
  counter = (counter + 1) % 1e6;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
