// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_PRECISION_INK } from '../src/core/precision-ink';
import { Editor } from '../src/renderer/editor';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it('preserves coalesced contact and the release position, then restores the classic gesture', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('Path2D', class { arc() {} moveTo() {} lineTo() {} closePath() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
  const host = document.createElement('div');
  host.hasPointerCapture = () => false;
  document.body.append(host);
  const editor = new Editor(host, {
    onChange() {}, onToolChange() {}, onSelectionChange() {}, undo() {}, redo() {}, convertSelection() {},
  });
  const pen = (clientX: number, pressure: number, buttons = 1) =>
    ({ pointerType: 'pen', clientX, clientY: 10, pressure, buttons, pointerId: 3, button: 0 });
  const send = (type: string, event: ReturnType<typeof pen>, samples?: ReturnType<typeof pen>[]) =>
    host.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), event,
      { getCoalescedEvents: () => samples ?? [] }));
  try {
    send('pointerdown', pen(10, 0));
    send('pointermove', pen(12, 0.75), [pen(10, 0.5), pen(11, 0, 0), pen(12, 0.75)]);
    // A change in the panel during an ongoing gesture applies only to the next one.
    editor.writingInk = undefined;
    send('pointerup', pen(13, 0, 0));
    const [first] = editor.buildFile().strokes;
    expect(first.ink).toEqual(DEFAULT_PRECISION_INK);
    expect(first.hasPressure).toBe(true);
    const origin = first.points[0][0];
    expect(first.points.map(([x, , p]) => [x - origin, p])).toEqual([
      [0, 0], [0, 0.5], [2, 0.75], [3, 0.75],
    ]);
    send('pointerdown', pen(30, 0.5));
    send('pointerup', pen(31, 0, 0));
    const [, classic] = editor.buildFile().strokes;
    expect(classic.ink).toBeUndefined();
    expect(classic.hasPressure).toBe(false);
    expect(classic.points).toHaveLength(1);
    editor.undo();
    expect(editor.buildFile().strokes).toEqual([first]);
    editor.redo();
    expect(editor.buildFile().strokes[1]).toEqual(classic);
  } finally {
    editor.destroy();
  }
});
