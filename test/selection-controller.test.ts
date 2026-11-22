import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stroke } from '../src/domain/entities';
import { DrawingEngine } from '../src/infrastructure/canvas-renderer';
import { SelectionController } from '../src/presentation/selection-controller';
import { ToolManager } from '../src/domain/tool-manager';

function context(): CanvasRenderingContext2D {
  return {
    save: vi.fn(), restore: vi.fn(), clearRect: vi.fn(), setTransform: vi.fn(),
    beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(),
    fill: vi.fn(), stroke: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(),
    quadraticCurveTo: vi.fn(), setLineDash: vi.fn(),
    globalAlpha: 1, globalCompositeOperation: 'source-over',
    fillStyle: '', strokeStyle: '', lineWidth: 1,
  } as unknown as CanvasRenderingContext2D;
}

function makeStroke(id: string, x: number, y: number): Stroke {
  return {
    id,
    tool: 'pen',
    color: '#ffffff',
    size: 4,
    opacity: 1,
    points: [[x, y, 0.5], [x + 20, y + 20, 0.5]],
    hasPressure: false,
    timestamp: 1,
  };
}

function pointer(
  type: string,
  x: number,
  y: number,
  options: { id?: number; shift?: boolean; pointerType?: string } = {},
): PointerEvent {
  return new PointerEvent(type, {
    pointerId: options.id ?? 1,
    pointerType: options.pointerType ?? 'mouse',
    button: 0,
    clientX: x,
    clientY: y,
    shiftKey: options.shift ?? false,
    bubbles: true,
    cancelable: true,
  });
}

describe('SelectionController', () => {
  let container: HTMLElement;
  let engine: DrawingEngine;
  let controller: SelectionController;
  let commit: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context());
    container = document.createElement('div');
    document.body.appendChild(container);
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 800 });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 600 });
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600,
      toJSON: () => ({}),
    });
    const tools = new ToolManager({ activeTool: 'selection' });
    engine = new DrawingEngine(container, 800, 600, tools);
    engine.loadStrokes([makeStroke('a', 10, 10), makeStroke('b', 100, 100)]);
    commit = vi.fn();
    controller = new SelectionController(document, container, engine, {
      isActive: () => engine.toolManager.activeTool === 'selection',
      activate: vi.fn(),
      commit,
    });
  });

  afterEach(() => {
    controller.destroy();
    engine.destroy();
    container.remove();
    vi.restoreAllMocks();
  });

  it('creates a simple marquee selection with mouse input', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));

    expect([...controller.getSelectedIds()]).toEqual(['a']);
  });

  it('adds a second marquee selection while Shift is held', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));
    controller.pointerDown(pointer('pointerdown', 90, 90, { shift: true }));
    controller.pointerMove(pointer('pointermove', 130, 130, { shift: true }));
    controller.pointerEnd(pointer('pointerup', 130, 130, { shift: true }));

    expect([...controller.getSelectedIds()]).toEqual(['a', 'b']);
  });

  it('moves selected strokes in drawing coordinates under pan and 200% zoom', () => {
    engine.setView({ scale: 2, offsetX: 100, offsetY: 50 });
    controller.pointerDown(pointer('pointerdown', 100, 50));
    controller.pointerMove(pointer('pointermove', 170, 120));
    controller.pointerEnd(pointer('pointerup', 170, 120));
    // Selection bounds are now around a. Drag from drawing (20,20) to (30,25):
    controller.pointerDown(pointer('pointerdown', 140, 90));
    controller.pointerMove(pointer('pointermove', 160, 100));
    controller.pointerEnd(pointer('pointerup', 160, 100));

    expect(engine.strokeManager.strokes[0].points[0].slice(0, 2)).toEqual([20, 15]);
    expect(commit).toHaveBeenCalledOnce();
  });

  it('accepts pen input and does not start selection for touch', () => {
    expect(controller.pointerDown(pointer('pointerdown', 0, 0, { pointerType: 'pen' }))).toBe(true);
    controller.pointerEnd(pointer('pointerup', 50, 50, { pointerType: 'pen' }));
    expect(controller.pointerDown(pointer('pointerdown', 0, 0, { pointerType: 'touch' }))).toBe(false);
  });

  it('Escape restores original geometry during a move and records no history', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));
    controller.pointerDown(pointer('pointerdown', 20, 20));
    controller.pointerMove(pointer('pointermove', 60, 60));

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(engine.strokeManager.strokes[0].points[0].slice(0, 2)).toEqual([10, 10]);
    expect(commit).not.toHaveBeenCalled();
    expect(controller.getSelectedIds().size).toBe(0);
  });

  it.each(['Delete', 'Backspace'])('%s deletes selected strokes as one undoable operation', (key) => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));

    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

    expect(engine.strokeManager.strokes.map((stroke) => stroke.id)).toEqual(['b']);
    expect(commit).toHaveBeenCalledOnce();
    engine.strokeManager.undo();
    expect(engine.strokeManager.strokes.map((stroke) => stroke.id)).toEqual(['a', 'b']);
  });

  it('undoes and redoes one whole move without changing the conversion history', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));
    controller.pointerDown(pointer('pointerdown', 20, 20));
    controller.pointerMove(pointer('pointermove', 30, 35));
    controller.pointerEnd(pointer('pointerup', 30, 35));

    expect(engine.strokeManager.strokes[0].points[0].slice(0, 2)).toEqual([20, 25]);
    engine.strokeManager.undo();
    expect(engine.strokeManager.strokes[0].points[0].slice(0, 2)).toEqual([10, 10]);
    engine.strokeManager.redo();
    expect(engine.strokeManager.strokes[0].points[0].slice(0, 2)).toEqual([20, 25]);
  });

  it('commits proportional corner scaling as one undoable operation', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));
    controller.pointerDown(pointer('pointerdown', 32, 32));
    controller.pointerMove(pointer('pointermove', 56, 56));
    controller.pointerEnd(pointer('pointerup', 56, 56));

    expect(engine.strokeManager.strokes[0].points[1][0]).toBeGreaterThan(30);
    expect(engine.strokeManager.strokes[0].size).toBeGreaterThan(4);
    expect(commit).toHaveBeenCalledOnce();
    engine.strokeManager.undo();
    expect(engine.strokeManager.strokes[0].points).toEqual([[10, 10, 0.5], [30, 30, 0.5]]);
    expect(engine.strokeManager.strokes[0].size).toBe(4);
  });
});
