// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultFile, type Point, type Stroke } from '../src/core/entities';
import { DEFAULT_PRECISION_INK } from '../src/core/precision-ink';
import { sharedVectorClipboard } from '../src/core/vector-clipboard';
import { Editor } from '../src/renderer/editor';

const stroke = (id: string, points: Point[], groupId?: string): Stroke => ({
  id, groupId, tool: 'pen', points, timestamp: 1, color: '#123456', size: 2,
  opacity: 0.8, hasPressure: true, ink: { ...DEFAULT_PRECISION_INK, pressureCurve: 1.4 },
});

describe('vector selection in the editor', () => {
  let editor: Editor;
  let host: HTMLElement;
  const changed = vi.fn();
  const newPath = vi.fn();

  beforeEach(() => {
    host = document.createElement('div');
    host.tabIndex = -1;
    host.hasPointerCapture = () => false;
    document.body.append(host);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('Path2D', class {
      constructor() { newPath(); }
      arc() {} moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {}
    });
    const context = {
      save() {}, restore() {}, setTransform() {}, translate() {}, clearRect() {}, fill() {},
      beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, setLineDash() {},
      stroke() {}, fillRect() {}, strokeRect() {}, fillText() {},
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as unknown as CanvasRenderingContext2D);
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
    changed.mockClear();
    newPath.mockClear();
    editor = new Editor(host, {
      onChange: changed, onToolChange() {}, onSelectionChange() {},
      undo: () => editor.undo(), redo: () => editor.redo(), convertSelection() {},
    });
    editor.setTool('selection');
  });

  afterEach(() => {
    editor.destroy();
    sharedVectorClipboard.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  function open(strokes: Stroke[]): void {
    editor.open({ ...createDefaultFile(), pageGuide: undefined, strokes });
    editor.engine.setView({ scale: 1, offsetX: 0, offsetY: 0 });
  }

  function pointer(type: string, x: number, y: number, shiftKey = false, pointerType = 'pen'): void {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y, shiftKey,
    });
    host.dispatchEvent(Object.assign(event, { pointerId: 7, pointerType, pressure: event.buttons ? 0.5 : 0 }));
  }

  function click(x: number, y: number, shift = false, device = 'pen'): void {
    pointer('pointerdown', x, y, shift, device);
    pointer('pointerup', x, y, shift, device);
  }

  function key(code: string, options: KeyboardEventInit = {}, target: EventTarget = host, type = 'keydown'): KeyboardEvent {
    const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, code, key: code, ...options });
    target.dispatchEvent(event);
    return event;
  }

  const selection = () => [...editor.selection.getSelectedIds()].sort();

  it('hits the nearest vector, toggles complete groups and misses the empty part of a bounding box', () => {
    open([
      stroke('dot', [[42, 22, 0.1]], 'pair'), stroke('mate', [[100, 110, 0.4]], 'pair'),
      stroke('diagonal', [[10, 10, 0.2], [55, 55, 0.6]]),
    ]);
    for (const scale of [0.25, 2]) {
      editor.engine.setView({ scale, offsetX: 10, offsetY: 15 });
      click(42 * scale + 10, 22 * scale + 15, false, 'mouse');
      expect(selection()).toEqual(['dot', 'mate']);
      click(42 * scale + 10, 22 * scale + 15, true);
      expect(selection()).toEqual([]);
      click(10 * scale + 10, 48 * scale + 15);
      expect(selection()).toEqual([]);
    }
  });

  it('selects a crossing segment with a rectangle or lasso and excludes the empty triangle corner', () => {
    open([stroke('line', [[5, 30, 0.2], [80, 30, 0.6]]), stroke('outside', [[53, 53, 0.5]])]);
    pointer('pointerdown', 20, 20);
    pointer('pointerup', 36, 47);
    expect(selection()).toEqual(['line']);
    key('Escape');
    editor.selection.lasso = true;
    pointer('pointerdown', 15, 15);
    pointer('pointermove', 61, 15);
    pointer('pointermove', 15, 61);
    pointer('pointerup', 15, 15);
    expect(selection()).toEqual(['line']);
  });

  it('pans with selection intact and commits move and scale as two independent gestures', () => {
    const source = stroke('dot', [[60, 60, 0.3]]);
    open([source]);
    click(60, 60);
    key('Space');
    pointer('pointerdown', 60, 60);
    pointer('pointermove', 90, 80);
    key('Space', {}, host, 'keyup');
    pointer('pointerup', 90, 80);
    expect(editor.tools.activeTool).toBe('selection');
    expect(editor.handActive).toBe(false);
    expect(editor.engine.getViewTransform().offsetX).toBe(30);
    expect(editor.buildFile().strokes).toEqual([source]);
    expect(selection()).toEqual(['dot']);
    expect(changed).not.toHaveBeenCalled();

    pointer('pointerdown', 90, 80);
    pointer('pointermove', 100, 80);
    expect(editor.buildFile().strokes).toEqual([source]);
    pointer('pointerup', 102, 80);
    const [moved] = editor.buildFile().strokes;
    expect(moved.points).toEqual([[72, 60, 0.3]]);
    const manager = editor.engine.strokeManager;
    expect([...manager.candidates({ x: 71, y: 59, width: 2, height: 2 })]).toEqual([moved]);
    expect([...manager.candidates({ x: 59, y: 59, width: 2, height: 2 })]).toEqual([]);
    expect(changed).toHaveBeenCalledTimes(1);
    editor.engine.render();
    expect(newPath).toHaveBeenCalledTimes(1);
    // The padded corner can scale a dot without competing with its move target.
    pointer('pointerdown', 116, 94);
    pointer('pointerup', 130, 108);
    expect(editor.buildFile().strokes[0].size).toBeGreaterThan(moved.size);
    expect(changed).toHaveBeenCalledTimes(2);
    editor.undo();
    expect(editor.buildFile().strokes).toEqual([moved]);
    editor.undo();
    expect(editor.buildFile().strokes).toEqual([source]);
    expect([...manager.candidates({ x: 59, y: 59, width: 2, height: 2 })]).toEqual([source]);
    editor.redo();
    editor.engine.render();
    expect(newPath).toHaveBeenCalledTimes(1);
  });

  it('drags the unrelated stroke under the pen instead of moving the surrounding selection', () => {
    const left = stroke('left', [[30, 30, 0.5]]);
    const right = stroke('right', [[150, 150, 0.5]]);
    const middle = stroke('middle', [[80, 80, 0.5]]);
    const otherPage = { ...createDefaultFile(), strokes: [stroke('other', [[80, 80, 0.5]])] };
    open([left, right, middle]);
    click(30, 30);
    click(150, 150, true);
    expect(selection()).toEqual(['left', 'right']);
    pointer('pointerdown', 80, 80);
    pointer('pointermove', 95, 90);
    pointer('pointerup', 95, 90);
    expect(editor.buildFile().strokes).toEqual([left, right, stroke('middle', [[95, 90, 0.5]])]);
    expect(selection()).toEqual(['middle']);
    editor.open(otherPage);
    expect(editor.buildFile().strokes).toEqual(otherPage.strokes);
    expect(selection()).toEqual([]);
  });

  it('copies between documents, keeps profiles and groups, and leaves shortcuts alone in text and dialogs', () => {
    const a = stroke('a', [[10, 20, 0.2], [20, 20, 0.7]]);
    const b = stroke('b', [[42, 42, 0.3]]);
    open([a, b]);
    click(15, 20);
    click(42, 42, true);
    const ctrl = { ctrlKey: true };
    key('KeyG', ctrl);
    const grouped = editor.buildFile().strokes;
    expect(grouped[0].groupId).toBeTruthy();
    expect(grouped[1].groupId).toBe(grouped[0].groupId);
    key('KeyC', ctrl);
    key('KeyX', ctrl);
    expect(editor.buildFile().strokes).toEqual([]);
    key('KeyZ', ctrl);
    expect(editor.buildFile().strokes).toEqual(grouped);
    key('KeyY', ctrl);
    expect(editor.buildFile().strokes).toEqual([]);

    const other = stroke('other', [[90, 90, 0.4]]);
    open([other]);
    editor.setTool('pen');
    expect(key('KeyV', ctrl).defaultPrevented).toBe(true);
    const [, pasted, mate] = editor.buildFile().strokes;
    expect(pasted.id).not.toBe(a.id);
    expect(pasted.groupId).not.toBe(grouped[0].groupId);
    expect(pasted.groupId).toBe(mate.groupId);
    expect(pasted).toMatchObject({ color: a.color, size: a.size, opacity: a.opacity, ink: a.ink, hasPressure: true });
    expect(pasted.points).toEqual([[34, 44, 0.2], [44, 44, 0.7]]);
    const dialog = document.createElement('dialog');
    dialog.open = true;
    const button = document.createElement('button');
    dialog.append(button);
    const preview = document.createElement('textarea');
    document.body.append(dialog, preview);
    expect(key('KeyV', ctrl, button).defaultPrevented).toBe(false);
    dialog.open = false;
    expect(key('KeyX', ctrl, preview).defaultPrevented).toBe(false);
    expect(editor.buildFile().strokes).toEqual([other, pasted, mate]);
    key('KeyG', { ...ctrl, shiftKey: true });
    expect(editor.buildFile().strokes[1].groupId).toBeUndefined();
    key('KeyD', ctrl);
    const duplicated = editor.buildFile().strokes;
    expect(duplicated).toHaveLength(5);
    expect(new Set(duplicated.map(item => item.id)).size).toBe(5);
    key('Delete');
    expect(editor.buildFile().strokes).toHaveLength(3);
    expect(editor.buildFile().strokes[0]).toEqual(other);
  });
});
