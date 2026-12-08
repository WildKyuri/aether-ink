import { describe, expect, it } from 'vitest';
import type { Stroke } from '../src/core/entities';
import { eraseStrokesAlongSegment, eraseSweep } from '../src/core/eraser-service';
import { StrokeManager } from '../src/core/stroke-manager';

function line(id: string, x: number, y: number): Stroke {
  return {
    id, tool: 'highlighter', color: '#ffff00', opacity: 0.3, size: 10,
    groupId: 'group', hasPressure: true, timestamp: 42,
    points: [[x - 90, y, 0.13], [x - 40, y, 0.26], [x + 40, y, 0.87], [x + 90, y, 0.94]],
  };
}

describe('indexed eraser', () => {
  it('sweeps across cells and preserves untouched geometry, pressure and paint order', () => {
    const left = line('left', -180, -300);
    const cut = line('cut', -3, 0);
    const right = line('right', 180, 300);
    const before = [left, cut, right];
    const manager = new StrokeManager();
    manager.setStrokes(before);

    expect(eraseSweep(manager, -3, -800, -3, 800, 4).size).toBe(1);
    expect(manager.strokes).toEqual([
      left,
      { ...cut, id: 'cut~0', points: cut.points.slice(0, 2) },
      { ...cut, id: 'cut~1', points: cut.points.slice(2) },
      right,
    ]);
    expect(manager.strokes[0]).toBe(left);
    expect(manager.strokes[3]).toBe(right);
    expect(eraseSweep(manager, -83, -17, -83, 17, 4).size).toBe(1);
    const after = manager.strokes.slice();
    expect(manager.commitReplace(before)).toBe(true);
    manager.undo();
    expect(manager.strokes).toEqual(before);
    manager.redo();
    expect(manager.strokes).toEqual(after);
    expect(eraseSweep(manager, -83, -17, -83, 17, 4).size).toBe(0);
  });

  it('keeps candidates current after imports, moves, history and cancellation', () => {
    const manager = new StrokeManager();
    const first = line('first', 260, 0);
    manager.setStrokes([first]);
    expect(eraseSweep(manager, 2, 0, 2, 0, 4).size).toBe(0);
    manager.moveStroke(first.id, -260, 0);
    expect(first.points[0]).toEqual([170, 0, 0.13]);
    const moved = manager.strokes.slice();
    expect(eraseSweep(manager, 0, 0, 0, 0, 4).size).toBe(1);
    manager.setStrokes(moved); // Escape rolls back the preview but keeps prior history.
    manager.undo();
    expect(manager.strokes).toEqual([first]);
    expect(eraseSweep(manager, 0, 0, 0, 0, 4).size).toBe(0);
    manager.redo();
    expect(manager.strokes).toEqual(moved);

    const added = line('added', 0, 10);
    manager.addStroke(added);
    expect(eraseSweep(manager, 0, 10, 0, 10, 4).has(added)).toBe(true);
    manager.reset();
    expect(eraseSweep(manager, 0, 0, 0, 10, 4).size).toBe(0);
  });

  it('matches exhaustive candidates on varied sweeps, including the overflow bucket', () => {
    const manager = new StrokeManager();
    let expected = Array.from({ length: 96 }, (_, i) =>
      line(`line-${i}`, (i % 8 - 4) * 72, (Math.floor(i / 8) - 6) * 50));
    expected.push({
      ...line('long', 0, 0),
      points: [[-100_000, 0, 0.2], [-90_000, 0, 0.4], [90_000, 0, 0.7], [100_000, 0, 1]],
    });
    manager.setStrokes(expected);
    for (let i = 0; i < 40; i++) {
      const x = Math.sin(i) * 390;
      const y = Math.cos(i) * 310;
      const sweep = [x, y, x + (i % 3 === 0 ? 220 : 15), y + 90, 1 + i % 15] as const;
      expected = eraseStrokesAlongSegment(expected, ...sweep).strokes;
      eraseSweep(manager, ...sweep);
      expect(manager.strokes).toEqual(expected);
    }
  });
});
