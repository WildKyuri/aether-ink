import { describe, expect, it } from 'vitest';
import type { Stroke } from '../src/domain/entities';
import {
  boundsForStrokeIds,
  moveSelected,
  normalizedBounds,
  scaleSelected,
  strokeIdsInBounds,
} from '../src/domain/selection-geometry';

function stroke(id: string, x1: number, y1: number, x2: number, y2: number, size = 4): Stroke {
  return {
    id,
    tool: 'pen',
    color: '#ffffff',
    size,
    opacity: 1,
    points: [[x1, y1, 0.5], [x2, y2, 0.5]],
    hasPressure: false,
    timestamp: 1,
  };
}

describe('selection geometry', () => {
  it('selects every curved-stroke envelope intersecting a drawing-space rectangle', () => {
    const strokes = [
      stroke('inside', 10, 10, 30, 30),
      stroke('outside', 100, 100, 120, 120),
    ];

    expect([...strokeIdsInBounds(strokes, normalizedBounds(0, 0, 40, 40))])
      .toEqual(['inside']);
  });

  it('computes one bounding box for multiple selected strokes including visual thickness', () => {
    const strokes = [stroke('a', 10, 20, 30, 40, 4), stroke('b', 50, 60, 80, 90, 8)];

    expect(boundsForStrokeIds(strokes, new Set(['a', 'b']))).toEqual({
      x: 8,
      y: 18,
      width: 76,
      height: 76,
    });
  });

  it('moves only selected vector points without changing pressure or thickness', () => {
    const strokes = [stroke('a', 10, 20, 30, 40), stroke('b', 50, 60, 80, 90)];

    const moved = moveSelected(strokes, new Set(['a']), 5.25, -3.5);

    expect(moved[0].points).toEqual([[15.25, 16.5, 0.5], [35.25, 36.5, 0.5]]);
    expect(moved[0].size).toBe(4);
    expect(moved[1]).toBe(strokes[1]);
  });

  it('scales points and stroke thickness proportionally about the opposite corner', () => {
    const strokes = [stroke('a', 10, 20, 30, 40, 4)];

    const scaled = scaleSelected(strokes, new Set(['a']), { x: 10, y: 20 }, 0.5);

    expect(scaled[0].points).toEqual([[10, 20, 0.5], [20, 30, 0.5]]);
    expect(scaled[0].size).toBe(2);
  });

  it('rejects degenerate and non-finite scales without introducing invalid coordinates', () => {
    const strokes = [stroke('a', 10, 20, 30, 40)];

    for (const scale of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = scaleSelected(strokes, new Set(['a']), { x: 10, y: 20 }, scale);
      expect(result[0].points.flat().every(Number.isFinite)).toBe(true);
      expect(result[0].points).toEqual(strokes[0].points);
    }
  });
});
