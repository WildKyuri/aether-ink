import { classicOutline } from './classic-ink';
import type { Stroke, Background } from './entities';
import { tracePrecisionInk, type PrecisionInk } from './precision-ink';

export const svgColor = /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgba?|hsla?)\([\d\s.,%+-]+\))$/i;

export function getSvgPathFromStroke(points: number[][]): string {
  if (points.length < 2) return '';

  const first = points[0];
  let d = `M${first[0].toFixed(2)},${first[1].toFixed(2)}`;

  for (let i = 1; i < points.length - 1; i++) {
    const cp = points[i];
    const next = points[i + 1];
    const midX = (cp[0] + next[0]) / 2;
    const midY = (cp[1] + next[1]) / 2;
    d += ` Q${cp[0].toFixed(2)},${cp[1].toFixed(2)} ${midX.toFixed(2)},${midY.toFixed(2)}`;
  }

  const last = points[points.length - 1];
  d += ` Q${last[0].toFixed(2)},${last[1].toFixed(2)} ${first[0].toFixed(2)},${first[1].toFixed(2)}Z`;

  return d;
}

export function getStrokeBounds(strokes: readonly Stroke[]): { x: number; y: number; width: number; height: number } {
  if (strokes.length === 0) return { x: 0, y: 0, width: 0, height: 0 };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const stroke of strokes) {
    for (const point of stroke.points) {
      if (point[0] < minX) minX = point[0];
      if (point[1] < minY) minY = point[1];
      if (point[0] > maxX) maxX = point[0];
      if (point[1] > maxY) maxY = point[1];
    }
  }

  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function svgBounds(strokes: readonly Stroke[]): [number, number, number, number] {
  const bounds = getStrokeBounds(strokes);
  const padding = strokes.reduce((pad, stroke) => (
    stroke.ink && Number.isFinite(stroke.size) ? Math.max(pad, stroke.size / 2 + 1) : pad
  ), 20);
  return [bounds.x - padding, bounds.y - padding, bounds.width + padding * 2, bounds.height + padding * 2];
}

function pathAppearance(stroke: Stroke): string {
  const color = svgColor.test(stroke.color) && !/[\v\f]/.test(stroke.color) ? stroke.color : 'black';
  const opacity = Number.isFinite(stroke.opacity) ? Math.min(1, Math.max(0, stroke.opacity)) : 1;
  return `fill="${color}" opacity="${opacity}"`;
}

export function exportSvg(strokes: Stroke[], background: Background): string {
  const [vx, vy, vw, vh] = svgBounds(strokes);

  let defs = '';
  let gridRect = '';

  if (background.grid) {
    const gs = background.gridSize;
    defs = `<defs><pattern id="grid" width="${gs}" height="${gs}" patternUnits="userSpaceOnUse"><path d="M ${gs} 0 L 0 0 0 ${gs}" fill="none" stroke="rgba(255,255,255,0.1)" stroke-width="0.5"/></pattern></defs>`;
    gridRect = `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="url(#grid)"/>`;
  }

  const paths = strokes.map((stroke) => {
    const d = stroke.ink ? precisionSvgPath(stroke, stroke.ink)
      : getSvgPathFromStroke(classicOutline(stroke.points, stroke.size, stroke.hasPressure));
    return `<path d="${d}" ${pathAppearance(stroke)}/>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}">${defs}${gridRect}${paths.join('')}</svg>`;
}

export class SvgGeometryError extends Error {
  constructor() {
    super('El dibujo contiene coordenadas o grosores fuera del rango que se puede representar en SVG.');
  }
}

/** Standalone SVG: stream one path per stroke so its translucent overlaps still fill once. */
export function* vectorSvgParts(strokes: readonly Stroke[]): Generator<string> {
  const box = svgBounds(strokes);
  if (!box.every(Number.isFinite)) throw new SvgGeometryError();
  yield `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.join(' ')}">`;
  for (const stroke of strokes) {
    yield '<path d="';
    if (stroke.ink) {
      yield* compactPrecisionPath(stroke, stroke.ink);
    } else {
      const path = getSvgPathFromStroke(classicOutline(stroke.points, stroke.size, stroke.hasPressure));
      if (/Infinity|NaN/.test(path)) throw new SvgGeometryError();
      yield path;
    }
    yield `" ${pathAppearance(stroke)}/>`;
  }
  yield '</svg>';
}

const PRECISION_BLOCK_POINTS = 512;

function* compactPrecisionPath(stroke: Stroke, style: PrecisionInk): Generator<string> {
  const number = (value: number): string => {
    if (!Number.isFinite(value)) throw new SvgGeometryError();
    return String(value);
  };
  const point = (x: number, y: number): string => `${number(x)} ${number(y)}`;
  for (let start = 0; start < stroke.points.length; start += PRECISION_BLOCK_POINTS) {
    const commands: string[] = [];
    let line = 'L';
    tracePrecisionInk({
      moveTo: (x, y) => {
        commands.push(`M${point(x, y)}`);
        line = 'L';
      },
      lineTo: (x, y) => {
        commands.push(`${line}${point(x, y)}`);
        line = ' ';
      },
      arc: (x, y, radius) => {
        const radii = number(radius);
        const arc = `${radii} ${radii} 0 1 1 `;
        commands.push(`A${arc}${point(x - radius, y)} ${arc}${point(x + radius, y)}`);
      },
      closePath: () => { commands.push('Z'); },
    }, stroke.points, stroke.size, stroke.hasPressure, style, start,
    Math.min(start + PRECISION_BLOCK_POINTS, stroke.points.length));
    yield commands.join('');
  }
}

function precisionSvgPath(stroke: Stroke, style: PrecisionInk): string {
  const commands: string[] = [];
  tracePrecisionInk({
    moveTo: (x, y) => { commands.push(`M${x},${y}`); },
    lineTo: (x, y) => { commands.push(`L${x},${y}`); },
    arc: (x, y, r) => {
      commands.push(`A${r},${r} 0 1,1 ${x - r},${y} A${r},${r} 0 1,1 ${x + r},${y}`);
    },
    closePath: () => { commands.push('Z'); },
  }, stroke.points, stroke.size, stroke.hasPressure, style);
  return commands.join(' ');
}
