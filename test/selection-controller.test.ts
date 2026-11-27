import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stroke } from '../src/domain/entities';
import { DrawingEngine } from '../src/infrastructure/canvas-renderer';
import { SelectionController } from '../src/presentation/selection-controller';
import { ToolManager } from '../src/domain/tool-manager';
import { VectorClipboard } from '../src/application/vector-clipboard';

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

function shortcut(code: string, options: { shift?: boolean; target?: HTMLElement } = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    code,
    key: code.replace('Key', '').toLowerCase(),
    ctrlKey: true,
    shiftKey: options.shift ?? false,
    bubbles: true,
    cancelable: true,
  });
  (options.target ?? document).dispatchEvent(event);
  return event;
}

describe('SelectionController', () => {
  let container: HTMLElement;
  let engine: DrawingEngine;
  let controller: SelectionController;
  let commit: ReturnType<typeof vi.fn>;
  let clipboard: VectorClipboard;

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
    clipboard = new VectorClipboard();
    controller = new SelectionController(document, container, engine, {
      isActive: () => engine.toolManager.activeTool === 'selection',
      activate: vi.fn(),
      commit,
    }, clipboard);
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

  it('prevents a later Canvas delete command from running with stroke deletion', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));
    const canvasDelete = vi.fn();
    document.addEventListener('keydown', canvasDelete, { capture: true, once: true });

    document.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Delete', bubbles: true, cancelable: true,
    }));

    expect(engine.strokeManager.strokes.map((stroke) => stroke.id)).toEqual(['b']);
    expect(canvasDelete).not.toHaveBeenCalled();
    document.removeEventListener('keydown', canvasDelete, true);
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
    engine.strokeManager.redo();
    expect(engine.strokeManager.strokes[0].size).toBeGreaterThan(4);
  });

  it('copies and pastes vectors with an offset, selects them and keeps paste undoable', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));

    shortcut('KeyC');
    shortcut('KeyV');

    expect(engine.strokeManager.strokes).toHaveLength(3);
    const pasted = engine.strokeManager.strokes[2];
    expect(pasted.id).not.toBe('a');
    expect(pasted.points).toEqual([[34, 34, 0.5], [54, 54, 0.5]]);
    expect(pasted).toMatchObject({ color: '#ffffff', size: 4, opacity: 1, tool: 'pen' });
    expect([...controller.getSelectedIds()]).toEqual([pasted.id]);
    expect(commit).toHaveBeenCalledOnce();
    engine.strokeManager.undo();
    expect(engine.strokeManager.strokes).toHaveLength(2);
    engine.strokeManager.redo();
    expect(engine.strokeManager.strokes).toHaveLength(3);
  });

  it('cuts a selection as one operation and undo restores it', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));

    shortcut('KeyX');

    expect(engine.strokeManager.strokes.map((stroke) => stroke.id)).toEqual(['b']);
    expect(commit).toHaveBeenCalledOnce();
    engine.strokeManager.undo();
    expect(engine.strokeManager.strokes.map((stroke) => stroke.id)).toEqual(['a', 'b']);
    expect(clipboard.hasContent()).toBe(true);
    engine.strokeManager.redo();
    expect(engine.strokeManager.strokes.map((stroke) => stroke.id)).toEqual(['b']);
  });

  it('duplicates without changing the clipboard and keeps the duplicate selected', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));

    shortcut('KeyD');

    const duplicate = engine.strokeManager.strokes[2];
    expect(duplicate.points).toEqual([[34, 34, 0.5], [54, 54, 0.5]]);
    expect([...controller.getSelectedIds()]).toEqual([duplicate.id]);
    expect(clipboard.hasContent()).toBe(false);
    engine.strokeManager.undo();
    expect(engine.strokeManager.strokes).toHaveLength(2);
    engine.strokeManager.redo();
    expect(engine.strokeManager.strokes).toHaveLength(3);
  });

  it('pastes copied vectors into another Blackboard surface', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));
    expect(controller.copySelected()).toBe(true);

    const otherContainer = document.createElement('div');
    document.body.appendChild(otherContainer);
    Object.defineProperty(otherContainer, 'clientWidth', { configurable: true, value: 800 });
    Object.defineProperty(otherContainer, 'clientHeight', { configurable: true, value: 600 });
    vi.spyOn(otherContainer, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600,
      toJSON: () => ({}),
    });
    const otherEngine = new DrawingEngine(otherContainer, 800, 600, engine.toolManager);
    otherEngine.loadStrokes([makeStroke('other', 200, 200)]);
    const otherCommit = vi.fn();
    const otherController = new SelectionController(document, otherContainer, otherEngine, {
      isActive: () => true,
      activate: vi.fn(),
      commit: otherCommit,
    }, clipboard);

    expect(otherController.paste()).toBe(true);
    expect(otherEngine.strokeManager.strokes).toHaveLength(2);
    expect(otherEngine.strokeManager.strokes[1].points).toEqual([[34, 34, 0.5], [54, 54, 0.5]]);
    expect(otherCommit).toHaveBeenCalledOnce();

    otherController.destroy();
    otherEngine.destroy();
    otherContainer.remove();
  });

  it('groups selected strokes and selecting one member expands to the complete group', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 140, 140));
    controller.pointerEnd(pointer('pointerup', 140, 140));

    expect(controller.groupSelected()).toBe(true);

    const [a, b] = engine.strokeManager.strokes;
    expect(a.groupId).toBeTruthy();
    expect(a.groupId).toBe(b.groupId);
    engine.strokeManager.undo();
    expect(engine.strokeManager.strokes.every((stroke) => !stroke.groupId)).toBe(true);
    engine.strokeManager.redo();
    expect(engine.strokeManager.strokes[0].groupId).toBe(engine.strokeManager.strokes[1].groupId);
    controller.clearSelection();
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));
    expect([...controller.getSelectedIds()]).toEqual(['a', 'b']);
  });

  it('moves a group as one unit and one undo restores both members', () => {
    engine.strokeManager.strokes[0].groupId = 'group';
    engine.strokeManager.strokes[1].groupId = 'group';
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));

    controller.pointerDown(pointer('pointerdown', 60, 60));
    controller.pointerMove(pointer('pointermove', 70, 75));
    controller.pointerEnd(pointer('pointerup', 70, 75));

    expect(engine.strokeManager.strokes[0].points[0].slice(0, 2)).toEqual([20, 25]);
    expect(engine.strokeManager.strokes[1].points[0].slice(0, 2)).toEqual([110, 115]);
    engine.strokeManager.undo();
    expect(engine.strokeManager.strokes[0].points[0].slice(0, 2)).toEqual([10, 10]);
    expect(engine.strokeManager.strokes[1].points[0].slice(0, 2)).toEqual([100, 100]);
  });

  it('scales every group member proportionally from one group bounding box', () => {
    engine.strokeManager.strokes[0].groupId = 'group';
    engine.strokeManager.strokes[1].groupId = 'group';
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));

    controller.pointerDown(pointer('pointerdown', 122, 122));
    controller.pointerMove(pointer('pointermove', 236, 236));
    controller.pointerEnd(pointer('pointerup', 236, 236));

    expect(engine.strokeManager.strokes[0].size).toBe(8);
    expect(engine.strokeManager.strokes[1].size).toBe(8);
    expect(engine.strokeManager.strokes[1].points[1].slice(0, 2)).toEqual([232, 232]);
  });

  it('ungroups without changing geometry and undo restores the group', () => {
    engine.strokeManager.strokes[0].groupId = 'group';
    engine.strokeManager.strokes[1].groupId = 'group';
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));
    const beforePoints = engine.strokeManager.strokes.map((stroke) => stroke.points);

    expect(controller.ungroupSelected()).toBe(true);

    expect(engine.strokeManager.strokes.every((stroke) => !stroke.groupId)).toBe(true);
    expect(engine.strokeManager.strokes.map((stroke) => stroke.points)).toEqual(beforePoints);
    engine.strokeManager.undo();
    expect(engine.strokeManager.strokes.every((stroke) => stroke.groupId === 'group')).toBe(true);
    engine.strokeManager.redo();
    expect(engine.strokeManager.strokes.every((stroke) => !stroke.groupId)).toBe(true);
  });

  it('deleting one selected group member removes the complete group without dangling metadata', () => {
    engine.strokeManager.strokes[0].groupId = 'group';
    engine.strokeManager.strokes[1].groupId = 'group';
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));

    expect(engine.strokeManager.strokes).toEqual([]);
    engine.strokeManager.undo();
    expect(engine.strokeManager.strokes.map((stroke) => stroke.groupId)).toEqual(['group', 'group']);
  });

  it('does not intercept native clipboard and grouping shortcuts in text fields', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));
    const input = document.createElement('textarea');
    document.body.appendChild(input);

    const cut = shortcut('KeyX', { target: input });
    const group = shortcut('KeyG', { target: input });

    expect(cut.defaultPrevented).toBe(false);
    expect(group.defaultPrevented).toBe(false);
    expect(engine.strokeManager.strokes).toHaveLength(2);
    input.remove();
  });

  it('does not claim Ctrl+G and consumes clipboard shortcuts before later Obsidian listeners', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));
    const nativeCommand = vi.fn();
    document.addEventListener('keydown', nativeCommand, { capture: true, once: true });

    const copy = shortcut('KeyC');

    expect(copy.defaultPrevented).toBe(true);
    expect(nativeCommand).not.toHaveBeenCalled();

    const graphCommand = vi.fn();
    document.addEventListener('keydown', graphCommand, { capture: true, once: true });
    const group = shortcut('KeyG');

    expect(group.defaultPrevented).toBe(false);
    expect(graphCommand).toHaveBeenCalledOnce();
    expect(engine.strokeManager.strokes.every((stroke) => !stroke.groupId)).toBe(true);
  });

  it('leaves Ctrl+Z and Ctrl+Y available to the surface history router after clipboard use', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));
    shortcut('KeyC');
    shortcut('KeyV');
    const historyRouter = vi.fn();
    document.addEventListener('keydown', historyRouter, { capture: true, once: true });

    const undo = shortcut('KeyZ');

    expect(undo.defaultPrevented).toBe(false);
    expect(historyRouter).toHaveBeenCalledOnce();
  });

  it('routes embed history after changing away from the selection tool without double execution', () => {
    const undo = vi.fn();
    const redo = vi.fn();
    controller.destroy();
    controller = new SelectionController(document, container, engine, {
      isActive: () => false,
      isSurfaceActive: () => true,
      activate: vi.fn(),
      commit,
      undo,
      redo,
    }, clipboard);
    const laterListener = vi.fn();
    document.addEventListener('keydown', laterListener, { capture: true, once: true });

    const undoEvent = shortcut('KeyZ');
    const redoEvent = shortcut('KeyY');

    expect(undoEvent.defaultPrevented).toBe(true);
    expect(redoEvent.defaultPrevented).toBe(true);
    expect(undo).toHaveBeenCalledOnce();
    expect(redo).toHaveBeenCalledOnce();
    expect(laterListener).not.toHaveBeenCalled();
    document.removeEventListener('keydown', laterListener, true);
  });

  it('routes keyboard copy and paste only to the active destination surface', () => {
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));
    let active = 'source';
    controller.destroy();
    controller = new SelectionController(document, container, engine, {
      isActive: () => active === 'source',
      activate: vi.fn(),
      commit,
    }, clipboard);
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));

    const otherContainer = document.createElement('div');
    document.body.appendChild(otherContainer);
    Object.defineProperty(otherContainer, 'clientWidth', { configurable: true, value: 800 });
    Object.defineProperty(otherContainer, 'clientHeight', { configurable: true, value: 600 });
    vi.spyOn(otherContainer, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600,
      toJSON: () => ({}),
    });
    const otherEngine = new DrawingEngine(otherContainer, 800, 600, engine.toolManager);
    otherEngine.loadStrokes([makeStroke('destination', 200, 200)]);
    const otherCommit = vi.fn();
    const otherController = new SelectionController(document, otherContainer, otherEngine, {
      isActive: () => active === 'destination',
      activate: vi.fn(),
      commit: otherCommit,
    }, clipboard);

    shortcut('KeyC');
    active = 'destination';
    shortcut('KeyV');

    expect(engine.strokeManager.strokes).toHaveLength(2);
    expect(otherEngine.strokeManager.strokes).toHaveLength(2);
    expect(otherCommit).toHaveBeenCalledOnce();

    otherController.destroy();
    otherEngine.destroy();
    otherContainer.remove();
  });

  it('releases keyboard listeners when the surface is destroyed', () => {
    controller.destroy();
    const nativeCopy = vi.fn();
    document.addEventListener('keydown', nativeCopy, { capture: true, once: true });

    const event = shortcut('KeyC');

    expect(event.defaultPrevented).toBe(false);
    expect(nativeCopy).toHaveBeenCalledOnce();
  });

  it('shows one discrete context menu only while a selection is active', () => {
    container.dispatchEvent(new MouseEvent('contextmenu', {
      clientX: 20, clientY: 20, bubbles: true, cancelable: true,
    }));
    expect(document.querySelector('.blackboard-selection-menu')).toBeNull();
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));

    container.dispatchEvent(new MouseEvent('contextmenu', {
      clientX: 20, clientY: 20, bubbles: true, cancelable: true,
    }));

    const menu = document.querySelector('.blackboard-selection-menu');
    expect(menu?.querySelectorAll('button')).toHaveLength(7);
    expect(menu?.textContent).toContain('Duplicate');
    expect(menu?.textContent).toContain('Convertir selección a Markdown');
    expect(menu?.textContent).not.toContain('Ctrl+G');
  });

  it('captures grouped selection vectors and invokes selection conversion from its menu', () => {
    controller.destroy();
    engine.strokeManager.setStrokes([
      { ...makeStroke('a', 10, 10), groupId: 'formula' },
      { ...makeStroke('b', 100, 100), groupId: 'formula' },
    ]);
    const convertSelection = vi.fn();
    controller = new SelectionController(document, container, engine, {
      isActive: () => true,
      activate: vi.fn(),
      commit,
      convertSelection,
    }, clipboard);
    controller.pointerDown(pointer('pointerdown', 0, 0));
    controller.pointerMove(pointer('pointermove', 50, 50));
    controller.pointerEnd(pointer('pointerup', 50, 50));

    expect(controller.snapshotSelectedStrokes().map((stroke) => stroke.id)).toEqual(['a', 'b']);
    container.dispatchEvent(new MouseEvent('contextmenu', {
      clientX: 20, clientY: 20, bubbles: true, cancelable: true,
    }));
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>('.blackboard-selection-menu button'))
      .find((entry) => entry.textContent?.includes('Convertir selección'));
    button?.click();

    expect(convertSelection).toHaveBeenCalledOnce();
  });
});
