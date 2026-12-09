import { describe, expect, it } from 'vitest';
import { getStroke, getStrokePoints } from 'perfect-freehand';
import { DEFAULT_PRECISION_INK, tracePrecisionInk } from '../src/core/precision-ink';
import { hasContactPressure, strokeSamples } from '../src/core/pointer-samples';
import { createDefaultFile, type Point, type Stroke } from '../src/core/entities';
import { deserialize, serialize } from '../src/core/file-format';
import { exportSvg } from '../src/core/export-service';
import { createRecognitionSnapshot } from '../src/core/recognition/snapshot';
import { eraseSweep } from '../src/core/eraser-service';
import { moveSelected, scaleSelected } from '../src/core/selection-geometry';
import { StrokeManager } from '../src/core/stroke-manager';
import { validateSettings } from '../src/main/settings-service';

function trace(points: Point[], options = DEFAULT_PRECISION_INK, hasPressure = true) {
  const circles: Array<[number, number, number]> = [];
  tracePrecisionInk({
    moveTo() {}, lineTo() {}, closePath() {},
    arc(x, y, r) { circles.push([x, y, r]); },
  }, points, 2, hasPressure, options);
  return circles;
}

function stroke(points: Point[]): Stroke {
  return {
    id: 's', size: 2, tool: 'pen', timestamp: 1, color: '#fff', opacity: 1,
    hasPressure: true, ink: DEFAULT_PRECISION_INK, points,
  };
}

describe('precision writing', () => {
  it('keeps every center of a small loop, corner and ending', () => {
    const points: Point[] = [[0, 0, 0.2], [1, 0, 0.3], [1, 1, 0.4], [0, 1, 0.5], [0, 0, 0.6]];
    expect(getStrokePoints(points, { size: 2 }).map(p => p.point)).not.toEqual(points.map(p => p.slice(0, 2)));
    const precise = trace(points, { ...DEFAULT_PRECISION_INK, smoothing: 1 });
    expect(precise.map(p => p.slice(0, 2))).toEqual(points.map(p => p.slice(0, 2)));
    expect(trace([[7, 8, 0]])).toEqual([[7, 8, 1 / 3]]);
    expect(trace([[7, 8, 0], [7.5, 8.5, 0.1]])).toHaveLength(2);
    const shallow: Point[] = [[0, 0, 0.2], [1, 0.3, 0.3], [2, 0, 0.4]];
    const smoothed = trace(shallow, { ...DEFAULT_PRECISION_INK, smoothing: 1 });
    expect(smoothed[1][1]).toBeCloseTo(0.15);
    expect(smoothed[2].slice(0, 2)).toEqual([2, 0]);
  });

  it('attenuates a pressure impulse, preserves a linear ramp and keeps mouse width constant', () => {
    const ramp: Point[] = [[0, 0, 0], [1, 0, 0.5], [2, 0, 1]];
    const radii = trace(ramp).map(p => p[2]);
    expect(radii[1]).toBeCloseTo((radii[0] + radii[2]) / 2);
    expect(trace([[0, 0, 0], [1, 0, 1], [2, 0, 0]])[1][2]).toBeCloseTo(radii[1]);
    expect(trace(ramp, { ...DEFAULT_PRECISION_INK, pressureCurve: 2 })[1][2]).toBeLessThan(radii[1]);
    expect(trace(ramp, DEFAULT_PRECISION_INK, false).map(p => p[2])).toEqual([2 / 3, 2 / 3, 2 / 3]);
    expect(ramp[0][2]).toBe(0);
    expect(ramp[2][2]).toBe(1);
  });

  it('traces the same contour when live frames receive different batches', () => {
    const points: Point[] = [[0, 0, 0], [1, 0.3, 0.7], [2, 0, 0.2], [1, 0, 0.55], [0, 0, 0.8]];
    const style = { ...DEFAULT_PRECISION_INK, smoothing: 0.75, pressureCurve: 1.5 };
    const render = (live: boolean) => {
      const commands: Array<[string, ...number[]]> = [];
      const path = {
        moveTo: (x: number, y: number) => { commands.push(['M', x, y]); },
        lineTo: (x: number, y: number) => { commands.push(['L', x, y]); },
        closePath: () => { commands.push(['Z']); },
        arc: (x: number, y: number, r: number) => { commands.push(['A', x, y, r]); },
      };
      if (live) {
        tracePrecisionInk(path, points.slice(0, 2), 2, true, style, 0, 1);
        tracePrecisionInk(path, points.slice(0, 4), 2, true, style, 1, 3);
        tracePrecisionInk(path, points, 2, true, style, 3);
      } else {
        tracePrecisionInk(path, points, 2, true, style);
      }
      return commands;
    };
    expect(render(true)).toEqual(render(false));
  });

  it('distinguishes zero-pressure contact and neutral pen pressure from hover or mouse', () => {
    const contact = { pointerType: 'pen', buttons: 1, pressure: 0, clientX: 1, clientY: 2 };
    const hover = { ...contact, buttons: 0 };
    const half = { ...contact, pressure: 0.5 };
    expect(hasContactPressure(contact)).toBe(true);
    expect(hasContactPressure(half)).toBe(true);
    expect(hasContactPressure({ ...half, pointerType: 'mouse' })).toBe(false);
    expect(strokeSamples({ ...half, getCoalescedEvents: () => [contact, hover, half] }, true))
      .toEqual([contact, half]);
  });

  it('preserves style and raw samples through save, snapshot, SVG, selection and history', async () => {
    const samples: Point[] = [[0, 0, 0.25], [20, 0, 0.5], [40, 0, 0.75]];
    const fresh = stroke(samples);
    const { ink: _ink, ...classic } = { ...fresh, id: 'legacy' };
    const file = { ...createDefaultFile(), strokes: [fresh, classic] };
    const reopened = deserialize(serialize(file)).file;
    expect(reopened.strokes).toEqual(file.strokes);
    const snapshot = await createRecognitionSnapshot('test.md', reopened);
    expect(snapshot.strokes[0].ink).toEqual(fresh.ink);
    expect(Object.isFrozen(snapshot.strokes[0].ink)).toBe(true);
    expect(snapshot.strokes[1].ink).toBeUndefined();
    const background = { type: 'blank', color: '#000', grid: false, gridSize: 20 } as const;
    expect(exportSvg([fresh], background)).toContain(' A');
    expect(exportSvg([classic], background)).toContain(' Q');
    expect(exportSvg([{ ...stroke([[0, 0, 1]]), size: 64 }], background))
      .toContain('viewBox="-33 -33 66 66"');
    expect(getStroke([...classic.points], { size: classic.size, thinning: 0.5, simulatePressure: false })).not.toHaveLength(0);

    const manager = new StrokeManager();
    manager.addStroke(fresh);
    const before = manager.strokes.slice();
    const ids = new Set(['s']);
    expect(moveSelected(before, ids, 2, 1)[0].ink).toEqual(fresh.ink);
    expect(scaleSelected(before, ids, { x: 0, y: 0 }, 2)[0].points[2]).toEqual([80, 0, 0.75]);
    eraseSweep(manager, 20, -10, 20, 10, 3);
    expect(manager.strokes.map(s => s.points)).toEqual([[samples[0]], [samples[2]]]);
    expect(manager.strokes.every(s => s.ink === fresh.ink)).toBe(true);
    manager.commitReplace(before);
    manager.undo();
    expect(manager.strokes).toEqual(before);
    manager.redo();
    expect(manager.strokes).toHaveLength(2);
  });

  it('loads old settings with the precision defaults and validates the new ranges', () => {
    expect(validateSettings({})).toMatchObject({
      writingMode: 'precision', writingSmoothing: 0, writingPressureCurve: 1,
    });
    expect(validateSettings({ writingMode: 'classic', writingSmoothing: 2, writingPressureCurve: 0 }))
      .toMatchObject({ writingMode: 'classic', writingSmoothing: 1, writingPressureCurve: 0.5 });
  });
});
