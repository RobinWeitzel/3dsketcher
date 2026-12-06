import type { Vec2 } from '../geom/vec';
import type { Frame } from '../geom/frame';

export type LineKind = 'solid' | 'construction' | 'center';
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

export type BaseFields = Base;

export interface LineEntity extends Base { type: 'line'; a: Vec2; b: Vec2 }
export interface PolylineEntity extends Base { type: 'polyline'; pts: Vec2[]; closed: boolean }
export interface CircleEntity extends Base { type: 'circle'; c: Vec2; r: number }
/** Arc runs counter-clockwise from `start` to `end` (radians, in plane coords). */
export interface ArcEntity extends Base { type: 'arc'; c: Vec2; r: number; start: number; end: number }
/** Smooth curve through `pts` (centripetal Catmull–Rom). */
export interface SplineEntity extends Base { type: 'spline'; pts: Vec2[]; closed: boolean }
/** Raw ink, lightly smoothed. Only on explicit request. */
export interface FreehandEntity extends Base { type: 'freehand'; pts: Vec2[] }

/** Linear dimension between a and b, drawn `off` to the left of a→b. */
export interface DimLinearEntity extends Base { type: 'dimLinear'; a: Vec2; b: Vec2; off: number }
/** Radius / diameter dimension of a circle or arc, leader at `angle`. */
export interface DimRadialEntity extends Base { type: 'dimRadial'; c: Vec2; r: number; angle: number; diameter: boolean }

export type ExtrudeOp = 'add' | 'cut' | 'surface';

/** How far an extrusion goes, measured along its plane's normal. */
export type Extent =
  | { type: 'depth'; d: number }
  | { type: 'symmetric'; d: number }
  | { type: 'throughAll'; dir: 1 | -1 };

/** One loop of an extrusion profile, in the extrusion's plane coordinates. */
export interface ProfileLoop {
  pts: Vec2[];
  /** Set when the loop is exactly one circle (for clean snapping). */
  circle?: { c: Vec2; r: number };
}

/**
 * An extrusion feature. Its profile is a region found from sketch entities
 * (`sources`); `loops` caches that region (outer loop CCW first, then holes)
 * and is kept up to date when the sketch changes (see geom/features.ts).
 * Surfaces extrude one open path (`closed` false).
 */
export interface ExtrusionEntity extends Base {
  type: 'extrusion';
  op: ExtrudeOp;
  extent: Extent;
  sources: string[];
  /** A point inside the region, used to find it again after sketch edits. */
  seed: Vec2;
  loops: ProfileLoop[];
  closed: boolean;
  /** The sketch no longer forms the region; the cached loops are used. */
  broken?: boolean;
}

export type Entity =
  | LineEntity
  | PolylineEntity
  | CircleEntity
  | ArcEntity
  | SplineEntity
  | FreehandEntity
  | DimLinearEntity
  | DimRadialEntity
  | ExtrusionEntity;

export type EntityType = Entity['type'];

/** Shape without identity/placement — what recognisers and tools produce. */
export type Shape =
  | Omit<LineEntity, keyof Base>
  | Omit<PolylineEntity, keyof Base>
  | Omit<CircleEntity, keyof Base>
  | Omit<ArcEntity, keyof Base>
  | Omit<SplineEntity, keyof Base>
  | Omit<FreehandEntity, keyof Base>
  | Omit<DimLinearEntity, keyof Base>
  | Omit<DimRadialEntity, keyof Base>
  | Omit<ExtrusionEntity, keyof Base>;

export const isFeature = (s: { type: string }): boolean => s.type === 'extrusion';

export const isDimension = (s: { type: string }): boolean => s.type === 'dimLinear' || s.type === 'dimRadial';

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
  /** How extruded solids are shown. */
  viewStyle: 'wire' | 'hidden' | 'shaded';
  /** Press and hold on a face in a drawing tool to put the work plane there. */
  planeShortcut: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  gridStep: 10,
  angleStep: 15,
  snapEnabled: true,
  gridSnap: true,
  recognize: true,
  handedness: 'right',
  viewStyle: 'hidden',
  planeShortcut: true,
};

export const DEFAULT_STYLE: Style = { kind: 'solid', weight: 2, color: '#1f2933' };

let counter = 0;
export function newId(prefix = 'e'): string {
  counter = (counter + 1) % 1e6;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
