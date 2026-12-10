import type { RecognitionSnapshot, Rect } from '../recognition';
import { snapshotStrokeBounds, unionRegionBounds } from './segmentation';

export type MathLayout = (ids: readonly string[]) => readonly Rect[];

/** Ink bands are only a spatial check; OCR does not supply a position per equation. */
export function mathLayout(snapshot: RecognitionSnapshot): MathLayout {
  const boundsById = new Map(snapshot.strokes.map((stroke) => [stroke.id, snapshotStrokeBounds(stroke)]));
  return (ids: readonly string[]): readonly Rect[] => {
    const boxes = ids.flatMap((id) => {
      const bounds = boundsById.get(id);
      return bounds && bounds.height > 0 ? [bounds] : [];
    }).sort((a, b) => a.y - b.y);
    const bands: Rect[] = [];
    for (const box of boxes) {
      const last = bands.at(-1);
      if (last && box.y <= last.y + last.height + 2) {
        bands[bands.length - 1] = unionRegionBounds([last, box]);
      } else {
        bands.push(box);
      }
    }

    // A broad vertical gutter with ink on both sides at similar heights means reading order
    // cannot be mapped to these bands. Return no usable layout rather than guess a column.
    const area = unionRegionBounds(boxes);
    const byX = boxes.slice().sort((a, b) => a.x - b.x);
    let edge = -Infinity;
    for (const [index, box] of byX.entries()) {
      if (index > 0 && box.x - edge >= Math.max(18, area.width * 0.12)) {
        const left = unionRegionBounds(byX.slice(0, index));
        const right = unionRegionBounds(byX.slice(index));
        if (Math.min(left.y + left.height, right.y + right.height) > Math.max(left.y, right.y)) return [];
      }
      edge = Math.max(edge, box.x + box.width);
    }
    return bands;
  };
}

export function adjacentInkRows(first: Rect, second: Rect): boolean {
  const height = Math.max(first.height, second.height);
  const gap = second.y - first.y - first.height;
  const overlap = Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x);
  return gap <= height * 1.8 && overlap > 0 &&
    (Math.abs(first.x - second.x) <= height * 2 ||
      overlap >= Math.min(first.width, second.width) * 0.7);
}
