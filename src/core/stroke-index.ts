import type { Stroke } from './entities';
import type { Bounds } from './geometry';
import { intersects, strokePointBounds } from './selection-geometry';

const CELL_SIZE = 128;
const MAX_CELLS = 256;

function cells(bounds: Bounds): string[] | null {
  const left = Math.floor(bounds.x / CELL_SIZE);
  const top = Math.floor(bounds.y / CELL_SIZE);
  const right = Math.floor((bounds.x + bounds.width) / CELL_SIZE);
  const bottom = Math.floor((bounds.y + bounds.height) / CELL_SIZE);
  if (![left, top, right, bottom].every(Number.isSafeInteger) ||
      (right - left + 1) * (bottom - top + 1) > MAX_CELLS) return null;
  const keys: string[] = [];
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) keys.push(`${x}:${y}`);
  }
  return keys;
}

/** Grid of centerline bounds. Long strokes stay in a fallback bucket. */
export class StrokeIndex {
  private readonly entries = new Map<Stroke, string[] | null>();
  private readonly grid = new Map<string, Set<Stroke>>();
  private readonly overflow = new Set<Stroke>();

  add(stroke: Stroke): void {
    const bounds = strokePointBounds(stroke);
    if (!bounds || this.entries.has(stroke)) return;
    const keys = cells(bounds);
    this.entries.set(stroke, keys);
    if (!keys) {
      this.overflow.add(stroke);
      return;
    }
    for (const key of keys) {
      let bucket = this.grid.get(key);
      if (!bucket) this.grid.set(key, bucket = new Set());
      bucket.add(stroke);
    }
  }

  remove(stroke: Stroke): void {
    const keys = this.entries.get(stroke);
    this.entries.delete(stroke);
    if (!keys) {
      this.overflow.delete(stroke);
      return;
    }
    for (const key of keys) {
      const bucket = this.grid.get(key)!;
      bucket.delete(stroke);
      if (bucket.size === 0) this.grid.delete(key);
    }
  }

  sync(strokes: readonly Stroke[]): void {
    const live = new Set(strokes);
    for (const stroke of this.entries.keys()) {
      if (!live.has(stroke)) this.remove(stroke);
    }
    for (const stroke of live) this.add(stroke);
  }

  query(bounds: Bounds): Iterable<Stroke> {
    const keys = cells(bounds);
    // shortcut: a sweep spanning too many cells scans stroke bounds; use a tree if common.
    if (!keys) return this.entries.keys();
    const found = new Set(this.overflow);
    for (const key of keys) {
      for (const stroke of this.grid.get(key) ?? []) {
        if (intersects(bounds, strokePointBounds(stroke)!)) found.add(stroke);
      }
    }
    return found;
  }
}
