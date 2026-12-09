import type { Stroke } from './entities';
import type { Bounds } from './geometry';
import { StrokeIndex } from './stroke-index';
import { translateStroke } from './selection-geometry';

export interface Command {
  execute(): void;
  undo(): void;
}

export class StrokeManager {
  strokes: Stroke[] = [];
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private index = new StrokeIndex();
  private indexDirty = true;

  addStroke(stroke: Stroke): void {
    this.strokes.push(stroke);
    if (!this.indexDirty) this.index.add(stroke);
    this.undoStack.push({
      execute: () => { this.strokes.push(stroke); },
      undo: () => { const i = this.strokes.findIndex(s => s.id === stroke.id); if (i !== -1) this.strokes.splice(i, 1); },
    });
    this.redoStack.length = 0;
  }

  deleteStroke(id: string): void {
    const index = this.strokes.findIndex(s => s.id === id);
    if (index === -1) return;
    const deleted = this.strokes.splice(index, 1)[0];
    if (!this.indexDirty) this.index.remove(deleted);
    this.undoStack.push({
      execute: () => { const i = this.strokes.findIndex(s => s.id === deleted.id); if (i !== -1) this.strokes.splice(i, 1); },
      undo: () => { this.strokes.splice(index, 0, deleted); },
    });
    this.redoStack.length = 0;
  }

  moveStroke(id: string, dx: number, dy: number): void {
    const index = this.strokes.findIndex(stroke => stroke.id === id);
    if (index === -1) return;
    const before = this.strokes.slice();
    const stroke = before[index];
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return;
    this.strokes[index] = translateStroke(stroke, dx, dy);
    this.indexDirty = true;
    this.commitReplace(before);
  }

  /** Replace the list without recording history; bulk changes are indexed at the next query. */
  setStrokes(next: Stroke[]): void {
    this.strokes = next;
    this.indexDirty = true;
  }

  candidates(bounds: Bounds): Iterable<Stroke> {
    if (this.indexDirty) {
      this.index.sync(this.strokes);
      this.indexDirty = false;
    }
    return this.index.query(bounds);
  }

  applyErase(replacements: ReadonlyMap<Stroke, Stroke[]>): void {
    if (replacements.size === 0) return;
    const next: Stroke[] = [];
    for (const stroke of this.strokes) {
      const fragments = replacements.get(stroke);
      if (fragments) {
        for (const fragment of fragments) next.push(fragment);
      } else {
        next.push(stroke);
      }
    }
    this.strokes = next;
    if (this.indexDirty) return;
    for (const [stroke, fragments] of replacements) {
      this.index.remove(stroke);
      for (const fragment of fragments) this.index.add(fragment);
    }
  }

  /**
   * Record one undoable step from a pre-drag snapshot to the current stroke list. Returns
   * false (and records nothing) when the drag changed nothing. Stroke geometry is shared;
   * only the list is mutable. Store the affected span so long sessions don't retain two
   * full lists per gesture.
   */
  commitReplace(before: Stroke[]): boolean {
    const after = this.strokes;
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    if (start === before.length && start === after.length) return false;
    let endBefore = before.length;
    let endAfter = after.length;
    while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
      endBefore--;
      endAfter--;
    }
    const removed = before.slice(start, endBefore);
    const inserted = after.slice(start, endAfter);
    const replace = (count: number, strokes: Stroke[]) => {
      this.setStrokes(this.strokes.slice(0, start).concat(strokes, this.strokes.slice(start + count)));
    };
    this.undoStack.push({
      execute: () => replace(removed.length, inserted),
      undo: () => replace(inserted.length, removed),
    });
    this.redoStack.length = 0;
    return true;
  }

  clearAll(): void {
    const saved = this.strokes.slice();
    this.strokes = [];
    this.undoStack.push({
      execute: () => { this.strokes = []; },
      undo: () => { this.strokes = saved.slice(); },
    });
    this.redoStack.length = 0;
    this.indexDirty = true;
  }

  undo(): void {
    const cmd = this.undoStack.pop();
    if (!cmd) return;
    cmd.undo();
    this.indexDirty = true;
    this.redoStack.push(cmd);
  }

  redo(): void {
    const cmd = this.redoStack.pop();
    if (!cmd) return;
    cmd.execute();
    this.indexDirty = true;
    this.undoStack.push(cmd);
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  reset(): void {
    this.strokes = [];
    this.index = new StrokeIndex();
    this.indexDirty = true;
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}
