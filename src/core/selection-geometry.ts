import type { Stroke } from './entities';
import type { Bounds } from './geometry';

export type SelectionCorner = 'nw' | 'ne' | 'se' | 'sw';

export function cloneStrokes(strokes: readonly Stroke[]): Stroke[] {
  return strokes.map((stroke) => ({
    ...stroke,
    points: stroke.points.map((point) => [point[0], point[1], point[2]]),
  }));
}

export function normalizedBounds(
  ax: number,
  ay: number,
  bx: number,
  by: number,
): Bounds {
  return {
    x: Math.min(ax, bx),
    y: Math.min(ay, by),
    width: Math.abs(bx - ax),
    height: Math.abs(by - ay),
  };
}

// Published point arrays are replaced, never edited. Metadata-only edits share the cache.
const pointBounds = new WeakMap<Stroke['points'], Bounds | null>();

export function strokePointBounds(stroke: Stroke): Bounds | null {
  const cached = pointBounds.get(stroke.points);
  if (cached !== undefined) return cached;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of stroke.points) {
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) continue;
    minX = Math.min(minX, point[0]);
    minY = Math.min(minY, point[1]);
    maxX = Math.max(maxX, point[0]);
    maxY = Math.max(maxY, point[1]);
  }
  const bounds = Number.isFinite(minX)
    ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
    : null;
  pointBounds.set(stroke.points, bounds);
  return bounds;
}

export function strokeBounds(stroke: Stroke): Bounds | null {
  const bounds = strokePointBounds(stroke);
  if (!bounds) return null;
  const padding = Math.max(0, Number.isFinite(stroke.size) ? stroke.size / 2 : 0);
  return {
    x: bounds.x - padding,
    y: bounds.y - padding,
    width: bounds.width + padding * 2,
    height: bounds.height + padding * 2,
  };
}

export function intersects(a: Bounds, b: Bounds): boolean {
  return a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y;
}

export function strokeIdsInBounds(strokes: readonly Stroke[], area: Bounds): Set<string> {
  const result = new Set<string>();
  for (const stroke of strokes) {
    const bounds = strokeBounds(stroke);
    if (bounds && intersects(bounds, area)) result.add(stroke.id);
  }
  return result;
}

/** Selecting one member selects its complete persistent group. Ungrouped strokes stay local. */
export function expandGroupedStrokeIds(
  strokes: readonly Stroke[],
  ids: ReadonlySet<string>,
): Set<string> {
  const groupIds = new Set<string>();
  for (const stroke of strokes) {
    if (ids.has(stroke.id) && stroke.groupId) groupIds.add(stroke.groupId);
  }
  const expanded = new Set(ids);
  if (groupIds.size === 0) return expanded;
  for (const stroke of strokes) {
    if (stroke.groupId && groupIds.has(stroke.groupId)) expanded.add(stroke.id);
  }
  return expanded;
}

export function boundsForStrokeIds(
  strokes: readonly Stroke[],
  ids: ReadonlySet<string>,
): Bounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const stroke of strokes) {
    if (!ids.has(stroke.id)) continue;
    const bounds = strokeBounds(stroke);
    if (!bounds) continue;
    minX = Math.min(minX, bounds.x);
    minY = Math.min(minY, bounds.y);
    maxX = Math.max(maxX, bounds.x + bounds.width);
    maxY = Math.max(maxY, bounds.y + bounds.height);
  }
  return Number.isFinite(minX)
    ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
    : null;
}

export function pointInBounds(x: number, y: number, bounds: Bounds): boolean {
  return x >= bounds.x && x <= bounds.x + bounds.width &&
    y >= bounds.y && y <= bounds.y + bounds.height;
}

export function cornerAtPoint(
  x: number,
  y: number,
  bounds: Bounds,
  tolerance: number,
): SelectionCorner | null {
  const corners: Array<[SelectionCorner, number, number]> = [
    ['nw', bounds.x, bounds.y],
    ['ne', bounds.x + bounds.width, bounds.y],
    ['se', bounds.x + bounds.width, bounds.y + bounds.height],
    ['sw', bounds.x, bounds.y + bounds.height],
  ];
  for (const [corner, cx, cy] of corners) {
    if (Math.abs(x - cx) <= tolerance && Math.abs(y - cy) <= tolerance) return corner;
  }
  return null;
}

export function oppositeCorner(bounds: Bounds, corner: SelectionCorner): { x: number; y: number } {
  return {
    x: corner === 'nw' || corner === 'sw' ? bounds.x + bounds.width : bounds.x,
    y: corner === 'nw' || corner === 'ne' ? bounds.y + bounds.height : bounds.y,
  };
}

export function moveSelected(
  strokes: readonly Stroke[],
  ids: ReadonlySet<string>,
  dx: number,
  dy: number,
): Stroke[] {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return cloneStrokes(strokes);
  return strokes.map((stroke) => ids.has(stroke.id)
    ? {
        ...stroke,
        points: stroke.points.map((point) => [point[0] + dx, point[1] + dy, point[2]]),
      }
    : stroke);
}

export function scaleSelected(
  strokes: readonly Stroke[],
  ids: ReadonlySet<string>,
  anchor: { x: number; y: number },
  scale: number,
): Stroke[] {
  if (!Number.isFinite(scale) || scale <= 0) return cloneStrokes(strokes);
  const safeScale = Math.min(100, Math.max(0.01, scale));
  return strokes.map((stroke) => ids.has(stroke.id)
    ? {
        ...stroke,
        size: Math.max(0.01, stroke.size * safeScale),
        points: stroke.points.map((point) => [
          anchor.x + (point[0] - anchor.x) * safeScale,
          anchor.y + (point[1] - anchor.y) * safeScale,
          point[2],
        ]),
      }
    : stroke);
}
