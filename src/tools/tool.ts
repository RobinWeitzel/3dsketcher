import type { Vec2, Vec3 } from '../geom/vec';
import type { SketchDocument } from '../model/document';
import type { Command, History } from '../commands/commands';
import type { Entity, Shape, Style } from '../model/types';
import type { SnapEngine, SnapResult } from '../snap/snap';
import type { Viewport } from '../view/viewport';
import type { EntityView } from '../view/entityView';
import type { Overlay } from '../view/overlay';
import type { SolidView } from '../view/solidView';

export interface PenEvent {
  /** Canvas-local px. */
  px: Vec2;
  /** Extra intermediate samples (coalesced events), oldest first. */
  samples: Vec2[];
  pressure: number;
  time: number;
}

export interface Snapped {
  p: Vec2;
  p3: Vec3;
  res: SnapResult;
  /** mm per pixel at the point. */
  upp: number;
}

export interface ChipAction { label: string; run: () => void; primary?: boolean }

export interface ChoiceRow { key: string; options: [string, string][]; value: string }

export interface UiServices {
  chip(text: string, actions?: ChipAction[], timeoutMs?: number): void;
  hideChip(): void;
  askNumber(title: string, initial: number, unit?: string): Promise<number | null>;
  /** Keypad with rows of options above the numbers. */
  askNumberWith(title: string, initial: number, unit: string, rows: ChoiceRow[]): Promise<{ value: number; choices: Record<string, string> } | null>;
  toast(text: string): void;
  refreshContext(): void;
}

export interface ToolContext {
  doc: SketchDocument;
  history: History;
  vp: Viewport;
  view: EntityView;
  solid: SolidView;
  overlay: Overlay;
  snap: SnapEngine;
  ui: UiServices;
  /** Style for new entities. */
  style(): Style;
  /** Raw hit of the pen ray on the active plane. */
  hit(px: Vec2): { p: Vec2; p3: Vec3; upp: number } | null;
  /** Hit + snapping. */
  snapAt(px: Vec2, opts?: { from?: Vec2; exclude?: Set<string>; pointsOnly?: boolean }): Snapped | null;
  /** Re-snap a plane point (e.g. a recognised shape vertex) via its screen position. */
  snapPoint(p: Vec2, opts?: { from?: Vec2; pointsOnly?: boolean }): Snapped | null;
  snapSuspended(): boolean;
  /** Wrap a shape as an entity on the active plane/layer with the active style. */
  entity(shape: Shape, style?: Style): Entity;
  run(cmd: Command): void;
  /** Open the work plane tool, remembering the current tool. */
  enterPlaneMode(): void;
  /** Leave the work plane tool, back to the tool it was opened from. */
  endPlaneMode(): void;
}

export interface ToolButton {
  id: string;
  label: string;
  icon: string;
  active?: boolean;
  run: () => void;
}

export interface Tool {
  readonly id: string;
  readonly name: string;
  /** Short hint shown in the status bar. */
  hint(): string;
  activate(): void;
  deactivate(): void;
  down(e: PenEvent): void;
  move(e: PenEvent): void;
  up(e: PenEvent): void;
  hover(e: PenEvent): void;
  /** Escape / tool switch / undo: drop any half-finished state. */
  cancel(): void;
  /** Extra buttons for the context bar. */
  contextButtons?(): ToolButton[];
  /** True while a multi-step shape is in progress (blocks the hold-on-face plane shortcut). */
  busy?(): boolean;
}

export function fmt(mm: number): string {
  const a = Math.abs(mm);
  const s = a >= 100 ? mm.toFixed(0) : a >= 10 ? mm.toFixed(1) : mm.toFixed(2);
  return `${s.includes('.') ? s.replace(/\.?0+$/, '') : s} mm`;
}

export function fmtAngle(rad: number): string {
  let d = (rad * 180) / Math.PI;
  d = ((d % 360) + 360) % 360;
  return `${d.toFixed(d % 1 === 0 ? 0 : 1)}°`;
}
