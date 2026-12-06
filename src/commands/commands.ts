import type { SketchDocument } from '../model/document';
import type { Entity, Layer, NamedPlane } from '../model/types';
import { Frame, cloneFrame, framesEqual } from '../geom/frame';

export interface Command {
  label: string;
  do(doc: SketchDocument): void;
  undo(doc: SketchDocument): void;
}

export class AddEntities implements Command {
  label = 'Add';
  constructor(private list: Entity[]) {}
  do(doc: SketchDocument) { doc._addEntities(this.list); }
  undo(doc: SketchDocument) { doc._removeEntities(this.list); }
}

export class RemoveEntities implements Command {
  label = 'Delete';
  constructor(private list: Entity[]) {}
  do(doc: SketchDocument) { doc._removeEntities(this.list); }
  undo(doc: SketchDocument) { doc._addEntities(this.list); }
}

/** Replace entities by id (before/after must have matching ids). */
export class ReplaceEntities implements Command {
  label = 'Edit';
  constructor(private before: Entity[], private after: Entity[]) {}
  do(doc: SketchDocument) { doc._updateEntities(this.after); }
  undo(doc: SketchDocument) { doc._updateEntities(this.before); }
}

export class SetPlane implements Command {
  label = 'Move plane';
  private before: Frame;
  private after: Frame;
  constructor(before: Frame, after: Frame) {
    this.before = cloneFrame(before);
    this.after = cloneFrame(after);
  }
  do(doc: SketchDocument) { doc._setPlane(this.after); }
  undo(doc: SketchDocument) { doc._setPlane(this.before); }
  get isNoop() { return framesEqual(this.before, this.after); }
}

export class SetLayers implements Command {
  label = 'Layers';
  constructor(
    private before: { layers: Layer[]; active: string },
    private after: { layers: Layer[]; active: string },
  ) {}
  do(doc: SketchDocument) { doc._setLayers(this.after.layers, this.after.active); }
  undo(doc: SketchDocument) { doc._setLayers(this.before.layers, this.before.active); }
}

export class SetNamedPlanes implements Command {
  label = 'Planes';
  constructor(private before: NamedPlane[], private after: NamedPlane[]) {}
  do(doc: SketchDocument) { doc._setPlanes(this.after); }
  undo(doc: SketchDocument) { doc._setPlanes(this.before); }
}

export class Batch implements Command {
  constructor(public label: string, private cmds: Command[]) {}
  do(doc: SketchDocument) { for (const c of this.cmds) c.do(doc); }
  undo(doc: SketchDocument) { for (let i = this.cmds.length - 1; i >= 0; i--) this.cmds[i].undo(doc); }
}

export class History {
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private listeners = new Set<() => void>();

  constructor(private doc: SketchDocument, private limit = 500) {}

  execute(cmd: Command): void {
    if (cmd instanceof SetPlane && cmd.isNoop) return;
    cmd.do(this.doc);
    this.undoStack.push(cmd);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
    this.notify();
  }

  undo(): Command | null {
    const c = this.undoStack.pop();
    if (!c) return null;
    c.undo(this.doc);
    this.redoStack.push(c);
    this.notify();
    return c;
  }

  redo(): Command | null {
    const c = this.redoStack.pop();
    if (!c) return null;
    c.do(this.doc);
    this.undoStack.push(c);
    this.notify();
    return c;
  }

  /** The most recent command, if it is still on top of the stack. */
  get last(): Command | undefined {
    return this.undoStack[this.undoStack.length - 1];
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.notify();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() { for (const fn of this.listeners) fn(); }
}
