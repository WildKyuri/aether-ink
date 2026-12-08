import { describe, expect, it } from 'vitest';
import type { BlackboardFile, Stroke } from '../src/core/entities';
import { deserialize, serialize } from '../src/core/file-format';
import { eraseStrokesAlongSegment } from '../src/core/eraser-service';
import { moveSelected, scaleSelected, strokeBounds } from '../src/core/selection-geometry';
import { pageSize } from '../src/core/page-guide';

function stroke(id: string, points: Array<[number, number, number]>): Stroke {
  return {
    id,
    tool: 'pen',
    color: '#ffffff',
    size: 2,
    opacity: 1,
    points,
    hasPressure: true,
    timestamp: 1,
  };
}

function file(strokes: Stroke[]): BlackboardFile {
  return {
    version: 3,
    width: 800,
    height: 600,
    strokes,
    background: { color: 'transparent' },
  };
}

describe('file format', () => {
  it('round-trips a drawing without losing geometry', () => {
    const original = file([stroke('a', [[1, 2, 0.5], [10.25, 20.5, 0.75]])]);
    const result = deserialize(serialize(original));
    expect(result.readonly).toBe(false);
    expect(result.file.strokes).toHaveLength(1);
    expect(result.file.strokes[0].points).toEqual([[1, 2, 0.5], [10.25, 20.5, 0.75]]);
  });

  it('refuses truncated JSON instead of returning an empty writable drawing', () => {
    const result = deserialize('{"version":3,"strokes":[');
    expect(result.readonly).toBe(true);
    expect(result.warnings).toContain('Invalid JSON');
  });

  it('marks an empty source as empty and not readonly', () => {
    const result = deserialize('   ');
    expect(result.empty).toBe(true);
    expect(result.readonly).toBe(false);
  });

  it('marks a file from a newer version as readonly', () => {
    const result = deserialize(JSON.stringify({ ...file([]), version: 4 }));
    expect(result.readonly).toBe(true);
  });

  it('drops strokes that cannot be rendered and keeps the rest', () => {
    const raw = { ...file([]), strokes: [{ id: 'bad' }, stroke('ok', [[0, 0, 0.5]])] };
    const result = deserialize(JSON.stringify(raw));
    expect(result.file.strokes.map((entry) => entry.id)).toEqual(['ok']);
  });
});

describe('rubber eraser', () => {
  it('splits a stroke where the segment crosses it and keeps both sides', () => {
    const pen = stroke('a', [[0, 0, 0.5], [10, 0, 0.5], [20, 0, 0.5], [30, 0, 0.5], [40, 0, 0.5]]);
    const result = eraseStrokesAlongSegment([pen], 20, -10, 20, 10, 2);
    expect(result.changed).toBe(true);
    const points = result.strokes.flatMap((entry) => entry.points);
    expect(points.length).toBeGreaterThan(0);
    expect(points.some((point) => Math.abs(point[0] - 20) < 2)).toBe(false);
  });

  it('leaves untouched strokes by reference', () => {
    const pen = stroke('a', [[0, 0, 0.5], [10, 0, 0.5]]);
    const result = eraseStrokesAlongSegment([pen], 100, 100, 120, 120, 2);
    expect(result.changed).toBe(false);
    expect(result.strokes[0]).toBe(pen);
  });
});

describe('selection geometry', () => {
  it('moves only the selected strokes', () => {
    const a = stroke('a', [[0, 0, 0.5]]);
    const b = stroke('b', [[0, 0, 0.5]]);
    const moved = moveSelected([a, b], new Set(['a']), 5, -3);
    expect(moved[0].points[0]).toEqual([5, -3, 0.5]);
    expect(moved[1]).toBe(b);
  });

  it('scales stroke size and points around the anchor', () => {
    const a = stroke('a', [[10, 10, 0.5], [20, 20, 0.5]]);
    const scaled = scaleSelected([a], new Set(['a']), { x: 0, y: 0 }, 2);
    expect(scaled[0].size).toBe(4);
    expect(scaled[0].points[1]).toEqual([40, 40, 0.5]);
  });

  it('computes bounds including the stroke width', () => {
    const bounds = strokeBounds(stroke('a', [[0, 0, 0.5], [10, 10, 0.5]]));
    expect(bounds).not.toBeNull();
    expect(bounds!.width).toBeGreaterThan(10);
  });
});

describe('page guides', () => {
  it('has physical sizes for paper modes and none for free mode', () => {
    expect(pageSize('a4-portrait')).toEqual({ width: 840, height: 1188 });
    expect(pageSize('free')).toBeNull();
  });
});
