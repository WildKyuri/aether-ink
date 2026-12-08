// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpacePan } from '../src/core/space-pan';

function space(type: 'keydown' | 'keyup', target: EventTarget = document): void {
  target.dispatchEvent(new KeyboardEvent(type, {
    code: 'Space', key: ' ', bubbles: true, cancelable: true,
  }));
}

function pen(type: string, x = 0, overrides: MouseEventInit = {}): PointerEvent {
  return Object.assign(new MouseEvent(type, {
    button: 0, buttons: 1, clientX: x, cancelable: true, ...overrides,
  }), { pointerType: 'pen', pointerId: 9, pressure: overrides.buttons === 0 ? 0 : 0.42 }) as PointerEvent;
}

describe('temporary hand tool', () => {
  let surface: HTMLElement;
  let pan: SpacePan;
  let available: boolean;
  const panBy = vi.fn();
  const onModeChange = vi.fn();

  beforeEach(() => {
    surface = document.createElement('div');
    document.body.append(surface);
    panBy.mockClear();
    onModeChange.mockClear();
    available = true;
    pan = new SpacePan(surface, { panBy }, () => available, () => {}, onModeChange);
  });

  afterEach(() => {
    pan.destroy();
    document.body.replaceChildren();
  });

  it('tracks the pen until lift and stops moving the view when Space is released', () => {
    space('keydown');
    expect(pan.active).toBe(true);
    expect(pan.pointerDown(pen('pointerdown', 0, { button: -1 }))).toBe(true);
    pan.pointerMove(pen('pointermove', 20));
    space('keyup');
    expect(pan.active).toBe(false);
    expect(pan.pointerMove(pen('pointermove', 40))).toBe(true);
    expect(panBy.mock.calls).toEqual([[20, 0]]);
    expect(pan.pointerEnd(pen('pointerup', 40, { buttons: 0 }))).toBe(true);
    expect(pan.pointerDown(pen('pointerdown'))).toBe(false);
    expect(onModeChange.mock.calls).toEqual([[true], [false]]);
  });

  it('does not take Space from fields, buttons or a blocked keyboard context', () => {
    const input = document.createElement('input');
    const button = document.createElement('button');
    document.body.append(input, button);
    space('keydown', input);
    space('keydown', button);
    available = false;
    space('keydown');
    expect(pan.active).toBe(false);
    expect(panBy).not.toHaveBeenCalled();
  });

  it('releases temporary pan on blur and does not treat hover as contact', () => {
    space('keydown');
    expect(pan.pointerDown(pen('pointerdown', 0, { button: -1, buttons: 0 }))).toBe(false);
    expect(pan.pointerDown(pen('pointerdown'))).toBe(true);
    window.dispatchEvent(new Event('blur'));
    expect(pan.active).toBe(false);
    expect(pan.pointerMove(pen('pointermove', 20))).toBe(false);
    expect(panBy).not.toHaveBeenCalled();
  });
});
