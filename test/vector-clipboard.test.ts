import { describe, expect, it } from 'vitest';
import type { Stroke } from '../src/domain/entities';
import { VectorClipboard } from '../src/application/vector-clipboard';

function stroke(id: string, x: number, groupId?: string): Stroke {
  return {
    id,
    groupId,
    tool: 'highlighter',
    color: '#ff00aa',
    size: 22,
    opacity: 0.3,
    points: [[x, 10, 0.25], [x + 10, 20, 0.8]],
    hasPressure: true,
    timestamp: 123,
  };
}

describe('VectorClipboard', () => {
  it('copies a deep vector snapshot without retaining references to the source', () => {
    const clipboard = new VectorClipboard();
    const source = [stroke('a', 10)];

    clipboard.copy(source);
    source[0].points[0][0] = 999;
    source[0].color = '#000000';
    const pasted = clipboard.paste();

    expect(pasted[0].points[0]).toEqual([34, 34, 0.25]);
    expect(pasted[0]).toMatchObject({
      tool: 'highlighter',
      color: '#ff00aa',
      size: 22,
      opacity: 0.3,
      hasPressure: true,
      timestamp: 123,
    });
    expect(pasted[0].id).not.toBe('a');
  });

  it('offsets repeated pastes visibly and gives every insertion new IDs', () => {
    const clipboard = new VectorClipboard();
    clipboard.copy([stroke('a', 10)]);

    const first = clipboard.paste();
    const second = clipboard.paste();

    expect(first[0].points[0].slice(0, 2)).toEqual([34, 34]);
    expect(second[0].points[0].slice(0, 2)).toEqual([58, 58]);
    expect(second[0].id).not.toBe(first[0].id);
  });

  it('remaps copied groups as one independent group', () => {
    const clipboard = new VectorClipboard();
    clipboard.copy([stroke('a', 10, 'original'), stroke('b', 30, 'original')]);

    const pasted = clipboard.paste();

    expect(pasted[0].groupId).toBeTruthy();
    expect(pasted[0].groupId).toBe(pasted[1].groupId);
    expect(pasted[0].groupId).not.toBe('original');
  });

  it('duplicates without replacing the clipboard payload', () => {
    const clipboard = new VectorClipboard();
    clipboard.copy([stroke('clipboard', 100)]);

    const duplicate = clipboard.duplicate([stroke('selection', 10)]);
    const pasted = clipboard.paste();

    expect(duplicate[0].points[0].slice(0, 2)).toEqual([34, 34]);
    expect(pasted[0].points[0].slice(0, 2)).toEqual([124, 34]);
  });
});
