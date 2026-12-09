import { getStroke } from 'perfect-freehand';
import type { Point } from './entities';

export function classicOutline(points: readonly Readonly<Point>[], size: number, hasPressure: boolean): number[][] {
  // perfect-freehand accepts a mutable type but derives its output without editing the input.
  return getStroke(points as Point[], { size, thinning: 0.5, simulatePressure: !hasPressure });
}
