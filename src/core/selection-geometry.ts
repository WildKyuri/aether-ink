import type { Stroke } from './entities';
import { distToSegment, segmentDistance, type Bounds } from './geometry';

export type SelectionCorner = 'nw' | 'ne' | 'se' | 'sw';
export type SelectionPoint = { x: number; y: number };

export function cloneStrokes(strokes: readonly Stroke[]): Stroke[] {
  return strokes.map((stroke) => ({
    ...stroke,
    ...(stroke.ink && { ink: { ...stroke.ink } }),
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
  const padding = strokeRadius(stroke);
  return {
    x: bounds.x - padding,
    y: bounds.y - padding,
    width: bounds.width + padding * 2,
    height: bounds.height + padding * 2,
  };
}

function strokeRadius(stroke: Stroke): number {
  return Number.isFinite(stroke.size) ? Math.max(0, stroke.size / 2) : 0;
}

export function intersects(a: Bounds, b: Bounds): boolean {
  return a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y;
}

export function strokeIdsInArea(
  strokes: readonly Stroke[], area: Bounds, polygon?: readonly SelectionPoint[],
): Set<string> {
  const edges = polygon ?? [
    { x: area.x, y: area.y }, { x: area.x + area.width, y: area.y },
    { x: area.x + area.width, y: area.y + area.height }, { x: area.x, y: area.y + area.height },
  ];
  const result = new Set<string>();
  for (const stroke of strokes) {
    const bounds = strokeBounds(stroke);
    if (!bounds || !intersects(bounds, area)) continue;
    if (!polygon && pointInBounds(bounds.x, bounds.y, area) &&
        pointInBounds(bounds.x + bounds.width, bounds.y + bounds.height, area)) {
      result.add(stroke.id);
      continue;
    }
    const radius = strokeRadius(stroke);
    for (let i = 0; i < stroke.points.length; i++) {
      const [x, y] = stroke.points[i];
      const [prevX, prevY] = stroke.points[i - 1] ?? stroke.points[i];
      let inside = false;
      let touchesEdge = false;
      for (let j = 0, k = edges.length - 1; j < edges.length; k = j++) {
        const a = edges[k], b = edges[j];
        if ((a.y > y) !== (b.y > y) && x < a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y)) {
          inside = !inside;
        }
        if (Math.min(x, prevX) - radius <= Math.max(a.x, b.x) &&
            Math.max(x, prevX) + radius >= Math.min(a.x, b.x) &&
            Math.min(y, prevY) - radius <= Math.max(a.y, b.y) &&
            Math.max(y, prevY) + radius >= Math.min(a.y, b.y) &&
            segmentDistance(x, y, prevX, prevY, a.x, a.y, b.x, b.y) <= radius) {
          touchesEdge = true;
          break;
        }
      }
      if (inside || touchesEdge) {
        result.add(stroke.id);
        break;
      }
    }
  }
  return result;
}

/** The nearest trajectory within a screen-space tolerance; ties follow canvas stacking. */
export function strokeAtPoint(
  strokes: readonly Stroke[], { x, y }: SelectionPoint, tolerance: number,
): Stroke | undefined {
  const area = { x: x - tolerance, y: y - tolerance, width: tolerance * 2, height: tolerance * 2 };
  let closest: Stroke | undefined;
  let bestDistance = Infinity;
  for (let i = strokes.length - 1; i >= 0; i--) {
    const stroke = strokes[i];
    const bounds = strokeBounds(stroke);
    if (!bounds || !intersects(area, bounds)) continue;
    const hitRadius = tolerance + strokeRadius(stroke);
    for (let j = 0; j < stroke.points.length; j++) {
      const [ax, ay] = stroke.points[j];
      const [bx, by] = stroke.points[j - 1] ?? stroke.points[j];
      const distance = distToSegment(x, y, ax, ay, bx, by);
      if (distance <= hitRadius && (distance < bestDistance ||
          (distance === bestDistance && stroke.tool === 'pen' && closest?.tool === 'highlighter'))) {
        bestDistance = distance;
        closest = stroke;
      }
    }
  }
  return closest;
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
  if (ids.size === 0) return null;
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

export function selectionHandleBounds(bounds: Bounds, scale: number): Bounds {
  const width = Math.max(bounds.width, 28 / scale);
  const height = Math.max(bounds.height, 28 / scale);
  return {
    x: bounds.x - (width - bounds.width) / 2, y: bounds.y - (height - bounds.height) / 2, width, height,
  };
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

const translations = new WeakMap<Stroke['points'], { source: Stroke; dx: number; dy: number }>();

export function strokeTranslation(stroke: Stroke) {
  return translations.get(stroke.points);
}

/** Save absolute points; retain their source geometry only for the renderer's path cache. */
export function translateStroke(stroke: Stroke, dx: number, dy: number): Stroke {
  const moved: Stroke = {
    ...stroke,
    points: stroke.points.map(([x, y, pressure]) => [x + dx, y + dy, pressure]),
  };
  const previous = strokeTranslation(stroke);
  translations.set(moved.points, {
    source: previous?.source ?? stroke,
    dx: (previous?.dx ?? 0) + dx,
    dy: (previous?.dy ?? 0) + dy,
  });
  const bounds = strokePointBounds(stroke);
  if (bounds) {
    pointBounds.set(moved.points, normalizedBounds(
      bounds.x + dx, bounds.y + dy, bounds.x + bounds.width + dx, bounds.y + bounds.height + dy,
    ));
  }
  return moved;
}

export function moveSelected(
  strokes: readonly Stroke[],
  ids: ReadonlySet<string>,
  dx: number,
  dy: number,
): Stroke[] {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return [...strokes];
  return strokes.map((stroke) => ids.has(stroke.id)
    ? translateStroke(stroke, dx, dy)
    : stroke);
}

export function scaleSelected(
  strokes: readonly Stroke[],
  ids: ReadonlySet<string>,
  anchor: { x: number; y: number },
  scale: number,
): Stroke[] {
  if (!Number.isFinite(scale) || scale <= 0 || scale === 1) return [...strokes];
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
