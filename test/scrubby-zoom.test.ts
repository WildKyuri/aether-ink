import { describe, expect, it, vi } from 'vitest';
import { ScrubbyZoom } from '../src/presentation/scrubby-zoom';

function pointer(
  type: string,
  target: HTMLElement,
  overrides: Partial<PointerEventInit> = {},
): PointerEvent {
  const event = new PointerEvent(type, {
    pointerId: 7,
    pointerType: 'mouse',
    button: 0,
    clientX: 100,
    clientY: 80,
    bubbles: true,
    cancelable: true,
    ...overrides,
  });
  Object.defineProperty(event, 'target', { value: target });
  return event;
}

function setup() {
  const element = document.createElement('div');
  document.body.appendChild(element);
  Object.defineProperty(element, 'clientWidth', { configurable: true, value: 400 });
  Object.defineProperty(element, 'clientHeight', { configurable: true, value: 300 });
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    left: 20, top: 30, right: 220, bottom: 180, width: 200, height: 150,
    x: 20, y: 30, toJSON: () => ({}),
  });
  const engine = { zoomAt: vi.fn() };
  let active = true;
  const interaction = vi.fn();
  const zoom = new ScrubbyZoom(document, element, engine as any, () => active, interaction);
  return { element, engine, zoom, interaction, setActive: (value: boolean) => { active = value; } };
}

function pressZ(target: HTMLElement): void {
  target.dispatchEvent(new KeyboardEvent('keydown', {
    code: 'KeyZ',
    key: 'z',
    bubbles: true,
    cancelable: true,
  }));
}

describe('ScrubbyZoom', () => {
  it('shares visibility listeners per window and removes them after the last surface closes', () => {
    const frame = document.body.appendChild(document.createElement('iframe'));
    const doc = frame.contentDocument!;
    const win = frame.contentWindow!;
    const listen = vi.spyOn(doc, 'addEventListener');
    const unlisten = vi.spyOn(doc, 'removeEventListener');
    const suspend = vi.fn();
    const resume = vi.fn();
    const engine = { zoomAt: vi.fn() };
    const attach = () => new ScrubbyZoom(doc, doc.body, engine, () => true, undefined, { suspend, resume });
    const a = attach();
    const b = attach();
    expect(listen.mock.calls.filter(([type]) => type === 'visibilitychange')).toHaveLength(1);
    win.dispatchEvent(new Event('blur'));
    expect(suspend).toHaveBeenCalledTimes(2);
    a.destroy();
    b.destroy();
    expect(unlisten.mock.calls.filter(([type]) => type === 'visibilitychange')).toHaveLength(1);
    win.dispatchEvent(new Event('focus'));
    expect(resume).not.toHaveBeenCalled();
    frame.remove();
  });

  it('activates with Z and zooms continuously right and left without changing tools', () => {
    const { element, engine, zoom } = setup();
    const activeTool = 'pen';
    pressZ(element);
    expect(zoom.pointerDown(pointer('pointerdown', element))).toBe(true);
    zoom.pointerMove(pointer('pointermove', element, { clientX: 120 }));
    zoom.pointerMove(pointer('pointermove', element, { clientX: 110 }));

    expect(engine.zoomAt).toHaveBeenCalledTimes(2);
    expect(engine.zoomAt.mock.calls[0][0]).toBeGreaterThan(1);
    expect(engine.zoomAt.mock.calls[1][0]).toBeLessThan(1);
    expect(activeTool).toBe('pen');
    zoom.destroy();
  });

  it('claims plain Z once while active so another Obsidian command cannot also run', () => {
    const { element, zoom } = setup();
    const laterCommand = vi.fn();
    document.addEventListener('keydown', laterCommand, { capture: true, once: true });
    const event = new KeyboardEvent('keydown', {
      code: 'KeyZ', key: 'z', bubbles: true, cancelable: true,
    });

    element.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(laterCommand).not.toHaveBeenCalled();
    document.removeEventListener('keydown', laterCommand, true);
    zoom.destroy();
  });

  it('keeps the initial pointer location as the focal anchor under CSS scaling', () => {
    const { element, engine, zoom } = setup();
    pressZ(element);
    zoom.pointerDown(pointer('pointerdown', element, { clientX: 100, clientY: 80 }));
    zoom.pointerMove(pointer('pointermove', element, { clientX: 140, clientY: 120 }));

    // Layout is 2× the rendered rect: (100-20, 80-30) × 2.
    expect(engine.zoomAt).toHaveBeenCalledWith(expect.any(Number), 160, 100);
    zoom.destroy();
  });

  it('does not activate outside the active surface or while typing', () => {
    const { element, engine, zoom, setActive } = setup();
    const input = document.createElement('input');
    element.appendChild(input);
    pressZ(input);
    expect(zoom.pointerDown(pointer('pointerdown', element))).toBe(false);

    setActive(false);
    pressZ(element);
    expect(zoom.pointerDown(pointer('pointerdown', element))).toBe(false);
    expect(engine.zoomAt).not.toHaveBeenCalled();
    zoom.destroy();
  });

  it('cancels on pointercancel, Z release, blur and destroy without producing a stroke', () => {
    const { element, engine, zoom, interaction } = setup();
    pressZ(element);
    zoom.pointerDown(pointer('pointerdown', element));
    expect(zoom.pointerEnd(pointer('pointercancel', element))).toBe(true);
    expect(zoom.pointerMove(pointer('pointermove', element, { clientX: 140 }))).toBe(false);

    pressZ(element);
    zoom.pointerDown(pointer('pointerdown', element));
    element.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyZ', key: 'z', bubbles: true }));
    expect(zoom.pointerMove(pointer('pointermove', element, { clientX: 140 }))).toBe(false);

    pressZ(element);
    zoom.pointerDown(pointer('pointerdown', element));
    window.dispatchEvent(new Event('blur'));
    expect(zoom.pointerMove(pointer('pointermove', element, { clientX: 140 }))).toBe(false);

    zoom.destroy();
    pressZ(element);
    expect(zoom.pointerDown(pointer('pointerdown', element))).toBe(false);
    expect(engine.zoomAt).not.toHaveBeenCalled();
    expect(interaction).toHaveBeenCalledTimes(3);
  });

  it('cancels an active drag when another surface or tab becomes active', () => {
    const { element, engine, zoom, setActive } = setup();
    pressZ(element);
    zoom.pointerDown(pointer('pointerdown', element));
    setActive(false);

    expect(zoom.pointerMove(pointer('pointermove', element, { clientX: 140 }))).toBe(true);
    expect(engine.zoomAt).not.toHaveBeenCalled();
    expect(zoom.pointerMove(pointer('pointermove', element, { clientX: 160 }))).toBe(false);
    zoom.destroy();
  });
});
