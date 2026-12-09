import type { Point, Stroke } from './entities';
import { distToSegment, segmentDistance } from './geometry';
import type { StrokeManager } from './stroke-manager';

export function findStrokesAtPoint(
  strokes: Stroke[],
  worldX: number,
  worldY: number,
  eraserSize: number,
): string[] {
  const toDelete: string[] = [];
  for (const stroke of strokes) {
    let hit = false;
    for (let pi = 0; pi < stroke.points.length; pi++) {
      const sp = stroke.points[pi];
      const dx = sp[0] - worldX;
      const dy = sp[1] - worldY;
      if (dx * dx + dy * dy < eraserSize * eraserSize) { hit = true; break; }
      if (pi > 0) {
        const prev = stroke.points[pi - 1];
        if (distToSegment(worldX, worldY, prev[0], prev[1], sp[0], sp[1]) < eraserSize) { hit = true; break; }
      }
    }
    if (hit) toDelete.push(stroke.id);
  }
  return toDelete;
}

export function eraseAtPoint(
  strokeManager: StrokeManager,
  worldX: number,
  worldY: number,
  eraserSize: number,
): boolean {
  const effectiveSize = Math.max(eraserSize, 15);
  const toDelete = findStrokesAtPoint(strokeManager.strokes, worldX, worldY, effectiveSize);
  for (const id of toDelete) strokeManager.deleteStroke(id);
  return toDelete.length > 0;
}

export interface EraseResult {
  /** The new stroke list; the same objects are reused for untouched strokes. */
  strokes: Stroke[];
  /** True when at least one stroke lost points (the caller must persist). */
  changed: boolean;
}

/**
 * Rubber-eraser pass along the segment the pointer travelled since the previous move.
 * Unlike `eraseAtPoint`, which deletes whole strokes, this removes only the part of each
 * stroke under the eraser and keeps the rest, splitting a stroke into fragments when the
 * rubber cuts through its middle. Untouched strokes are returned by reference.
 */
export function eraseStrokesAlongSegment(
  strokes: Stroke[],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  eraserSize: number,
): EraseResult {
  const replacements = erasedFragments(strokes, x0, y0, x1, y1, eraserSize);
  return replacements.size > 0
    ? { strokes: strokes.flatMap(stroke => replacements.get(stroke) ?? [stroke]), changed: true }
    : { strokes, changed: false };
}

export function eraseSweep(
  manager: StrokeManager, x0: number, y0: number, x1: number, y1: number, eraserSize: number,
): Map<Stroke, Stroke[]> {
  const r = Math.max(eraserSize, 1);
  const bounds = {
    x: Math.min(x0, x1) - r, y: Math.min(y0, y1) - r,
    width: Math.abs(x0 - x1) + 2 * r, height: Math.abs(y0 - y1) + 2 * r,
  };
  const replacements = erasedFragments(manager.candidates(bounds), x0, y0, x1, y1, r);
  manager.applyErase(replacements);
  return replacements;
}

function erasedFragments(
  strokes: Iterable<Stroke>, x0: number, y0: number, x1: number, y1: number, eraserSize: number,
): Map<Stroke, Stroke[]> {
  const r = Math.max(eraserSize, 1);
  const left = Math.min(x0, x1) - r;
  const right = Math.max(x0, x1) + r;
  const top = Math.min(y0, y1) - r;
  const bottom = Math.max(y0, y1) + r;
  const replacements = new Map<Stroke, Stroke[]>();

  for (const stroke of strokes) {
    const pts = stroke.points;
    const n = pts.length;
    if (n === 0) continue;

    const pointHit: boolean[] = [];
    let anyHit = false;
    for (let i = 0; i < n; i++) {
      const [x, y] = pts[i];
      const hit = x >= left && x <= right && y >= top && y <= bottom &&
        distToSegment(x, y, x0, y0, x1, y1) < r;
      pointHit.push(hit);
      if (hit) anyHit = true;
    }
    const edgeHit: boolean[] = [];
    for (let i = 0; i < n - 1; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      const outside = (ax < left && bx < left) || (ax > right && bx > right) ||
        (ay < top && by < top) || (ay > bottom && by > bottom);
      const hit = !outside && segmentDistance(ax, ay, bx, by, x0, y0, x1, y1) < r;
      edgeHit.push(hit);
      if (hit) anyHit = true;
    }

    if (!anyHit) continue;

    // Keep every run of consecutive points the rubber did not touch. An edge that crosses
    // the eraser ends the current run even when both of its endpoints are outside.
    const minimum = stroke.ink ? 1 : 2;
    const runs: Point[][] = [];
    let run: Point[] = [];
    for (let i = 0; i < n; i++) {
      if (pointHit[i]) {
        // The rubber covers this point: whatever run was open stops here.
        if (run.length >= minimum) runs.push(run);
        run = [];
        continue;
      }
      run.push(pts[i]);
      if (i < n - 1 && edgeHit[i]) {
        if (run.length >= minimum) runs.push(run);
        run = [];
      }
    }
    if (run.length >= minimum) runs.push(run);

    replacements.set(stroke, runs.map((points, k) => ({
      ...stroke,
      id: `${stroke.id}~${k}`,
      points,
    })));
  }

  return replacements;
}
