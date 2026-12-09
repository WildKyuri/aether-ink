import type { Point } from './entities';

/** The style is saved per stroke; preferences affect only future strokes. */
export interface PrecisionInk {
  readonly version: 1;
  readonly smoothing: number;
  readonly pressureCurve: number;
}

export const DEFAULT_PRECISION_INK: PrecisionInk = {
  version: 1, smoothing: 0, pressureCurve: 1,
};

export function readPrecisionInk(value: unknown): PrecisionInk | undefined {
  if (!value || typeof value !== 'object') return;
  const { version, smoothing, pressureCurve } = value as Partial<PrecisionInk>;
  if (version === 1 &&
      typeof smoothing === 'number' && smoothing >= 0 && smoothing <= 1 &&
      typeof pressureCurve === 'number' && pressureCurve >= 0.5 && pressureCurve <= 2) {
    return { version, smoothing, pressureCurve };
  }
}

type InkPath = Pick<Path2D, 'moveTo' | 'lineTo' | 'arc' | 'closePath'>;
type InkPoint = { x: number; y: number; radius: number };

function pressure(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.5;
}

function inkPoint(
  points: readonly Readonly<Point>[], index: number,
  size: number, hasPressure: boolean, style: PrecisionInk,
): InkPoint {
  const [x, y, raw] = points[index];
  const before = points[index - 1];
  const after = points[index + 1];
  let p = pressure(raw);
  if (hasPressure && before && after) {
    // Preserve a steady ramp and damp isolated spikes without altering the saved samples.
    p = (pressure(before[2]) + 2 * p + pressure(after[2])) / 4;
  }
  const radius = size * (hasPressure ? (0.5 + p ** style.pressureCurve) / 3 : 1 / 3);
  if (!before || !after || style.smoothing === 0) return { x, y, radius };

  const ax = x - before[0], ay = y - before[1];
  const bx = after[0] - x, by = after[1] - y;
  const a = Math.hypot(ax, ay), b = Math.hypot(bx, by);
  // A reversal or a corner (45° or sharper) stays at its actual position.
  if (a === 0 || b === 0 || ax * bx + ay * by <= Math.SQRT1_2 * a * b) return { x, y, radius };
  const dx = (bx * a - ax * b) / (a + b);
  const dy = (by * a - ay * b) / (a + b);
  const displacement = Math.hypot(dx, dy);
  const blend = displacement ? style.smoothing * Math.min(0.5, size / (8 * displacement)) : 0;
  return { x: x + dx * blend, y: y + dy * blend, radius };
}

/** Trace overlapping discs and quads with the same winding, to fill once at any opacity. */
export function tracePrecisionInk(
  path: InkPath, points: readonly Readonly<Point>[], size: number,
  hasPressure: boolean, style: PrecisionInk, start = 0, end = points.length,
): void {
  if (!Number.isFinite(size) || size <= 0) return;
  if (start >= end) return;
  let previous = start === 0 ? undefined : inkPoint(points, start - 1, size, hasPressure, style);
  for (let i = start; i < end; i++) {
    const current = inkPoint(points, i, size, hasPressure, style);
    const { x, y, radius } = current;
    path.moveTo(x + radius, y);
    path.arc(x, y, radius, 0, 2 * Math.PI);
    path.closePath();
    if (previous) {
      const dx = x - previous.x, dy = y - previous.y;
      const distance = Math.hypot(dx, dy);
      if (distance > Math.abs(radius - previous.radius)) {
        const nx = -dy / distance, ny = dx / distance;
        path.moveTo(previous.x + nx * previous.radius, previous.y + ny * previous.radius);
        path.lineTo(previous.x - nx * previous.radius, previous.y - ny * previous.radius);
        path.lineTo(x - nx * radius, y - ny * radius);
        path.lineTo(x + nx * radius, y + ny * radius);
        path.closePath();
      }
    }
    previous = current;
  }
}
