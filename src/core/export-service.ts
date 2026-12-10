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

export function getStrokeBounds(strokes: Stroke[]): { x: number; y: number; width: number; height: number } {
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

export function exportSvg(strokes: Stroke[], background: Background): string {
  const bounds = getStrokeBounds(strokes);
  const padding = strokes.reduce((pad, stroke) => (
    stroke.ink && Number.isFinite(stroke.size) ? Math.max(pad, stroke.size / 2 + 1) : pad
  ), 20);
  const vx = bounds.x - padding;
  const vy = bounds.y - padding;
  const vw = bounds.width + padding * 2;
  const vh = bounds.height + padding * 2;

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
    const color = svgColor.test(stroke.color) ? stroke.color : 'black';
    const opacity = Number.isFinite(stroke.opacity) ? Math.min(1, Math.max(0, stroke.opacity)) : 1;
    return `<path d="${d}" fill="${color}" opacity="${opacity}"/>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}">${defs}${gridRect}${paths.join('')}</svg>`;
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
