import { JSDOM } from 'jsdom';
import { installInstanceOf, installObsidianDom } from './setup';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, WorkspaceLeaf } from 'obsidian';
import { DEFAULT_PLUGIN_SETTINGS, DEFAULT_TOOL_STATE } from '../src/domain/entities';
import type { BlackboardFile } from '../src/domain/entities';

vi.mock('../src/infrastructure/canvas-renderer', () => {
  class MockDrawingEngine {
    strokeManager = {
      strokes: [] as any[],
      reset: vi.fn(),
      undo: vi.fn(),
      redo: vi.fn(),
      deleteStroke: vi.fn(),
      clearAll: vi.fn(),
      setStrokes: vi.fn((next: any[]) => { this.strokeManager.strokes = next; }),
      commitReplace: vi.fn(() => false),
      canUndo: vi.fn(() => true),
      canRedo: vi.fn(() => true),
    };
    toolManager: any = {
      setTool: vi.fn(),
      setColor: vi.fn(),
      setSize: vi.fn(),
      setDefaults: vi.fn(),
      activeTool: 'pen',
      activeSize: 2,
      activeColor: '#ffffff',
      activeOpacity: 1,
    };
    drawingWidth: number;
    drawingHeight: number;
    staticDirty = false;
    render = vi.fn();
    requestRender = vi.fn();
    getContentBounds = vi.fn().mockReturnValue({ x: 0, y: 0, width: 0, height: 0 });
    destroy = vi.fn();
    setCanvasSize = vi.fn((w: number, h: number) => {
      this.drawingWidth = w;
      this.drawingHeight = h;
    });
    centerInBox = vi.fn();
    resizeBox = vi.fn();
    setDisplaySize = vi.fn();
    refitToContent = vi.fn();
    panBy = vi.fn();
    zoomBy = vi.fn();
    zoomAt = vi.fn();
    setView = vi.fn();
    getViewTransform = vi.fn().mockReturnValue({ scale: 1, offsetX: 0, offsetY: 0 });
    screenToDrawing = vi.fn((clientX: number, clientY: number) => [clientX, clientY] as [number, number]);
    beginStroke = vi.fn();
    addPoint = vi.fn();
    endStroke = vi.fn();
    loadStrokes = vi.fn((strokes: any[]) => {
      this.strokeManager.reset();
      for (const s of strokes) {
        this.strokeManager.strokes.push(JSON.parse(JSON.stringify(s)));
      }
      this.staticDirty = true;
    });
    constructor(container?: HTMLElement, width?: number, height?: number, toolManager?: any) {
      this.drawingWidth = width ?? 800;
      this.drawingHeight = height ?? 600;
      // Honor an injected shared ToolManager.
      if (toolManager) this.toolManager = toolManager;
    }
  }
  return { DrawingEngine: MockDrawingEngine };
});

vi.mock('../src/application/file-format', () => ({
  serialize: vi.fn().mockReturnValue('{"version":2}'),
  deserialize: vi.fn().mockReturnValue({
    file: { version: 2, width: 800, height: 600, strokes: [], background: { color: 'transparent' }, viewport: { x: 0, y: 0, zoom: 1 }, settings: { smoothing: 0.5, streamline: 0.5 } },
    warnings: [],
    readonly: false,
  }),
}));

vi.mock('../src/application/export-service', () => ({
  exportSvg: vi.fn().mockReturnValue('<svg></svg>'),
}));

vi.mock('../src/domain/geometry', () => ({
  distToSegment: vi.fn().mockReturnValue(100),
  segmentDistance: vi.fn().mockReturnValue(100),
}));

import { BlackboardView, VIEW_TYPE } from '../src/presentation/blackboard-view';
import { DrawingEngine } from '../src/infrastructure/canvas-renderer';
import { DocumentStore } from '../src/application/document-store';
import { serialize, deserialize } from '../src/application/file-format';
import { SurfaceManager } from '../src/presentation/surface-manager';
import { ToolManager } from '../src/domain/tool-manager';
import { GlobalToolbar } from '../src/presentation/global-toolbar';

function createView(settings = DEFAULT_PLUGIN_SETTINGS): BlackboardView {
  const leaf = new WorkspaceLeaf();
  return new BlackboardView(leaf, settings);
}

function createViewWith(
  surfaceManager: any,
  toolManager: any,
  settings = DEFAULT_PLUGIN_SETTINGS,
  conversionHistory?: { undo(): void; redo(): void },
): BlackboardView {
  const leaf = new WorkspaceLeaf();
  return new BlackboardView(
    leaf,
    settings,
    surfaceManager,
    toolManager,
    undefined,
    undefined,
    conversionHistory,
  );
}

describe('BlackboardView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('view basics', () => {
    it('returns the correct view type', () => {
      const view = createView();

      const result = view.getViewType();

      expect(result).toBe(VIEW_TYPE);
    });

    it('exposes only detached selected vectors to OCR without measuring the full board', async () => {
      const manager = new SurfaceManager();
      const view = createViewWith(manager, undefined);
      const file = new TFile();
      file.path = 'Blackboard/Selection.blackboard';
      view.file = file;
      await view.onOpen();
      const engine = (view as any).engine;
      engine.strokeManager.strokes = [
        {
          id: 'selected', tool: 'pen', color: '#ffffff', size: 4, opacity: 1,
          points: [[10, 10, 0.5], [20, 20, 0.5]], hasPressure: false, timestamp: 1,
        },
        {
          id: 'outside', tool: 'pen', color: '#ffffff', size: 4, opacity: 1,
          points: [[100, 100, 0.5], [120, 120, 0.5]], hasPressure: false, timestamp: 2,
        },
      ];
      (view as any).selectionController.selected = new Set(['selected']);
      engine.getContentBounds.mockClear();
      const surface = (view as any).surface;
      const target = manager.conversionTargetForSurface(surface);

      const selection = target?.getSelectionFile?.();
      engine.strokeManager.strokes[0].points[0][0] = 999;

      expect(selection?.strokes.map((stroke) => stroke.id)).toEqual(['selected']);
      expect(selection?.strokes[0].points[0][0]).toBe(10);
      expect(engine.getContentBounds).not.toHaveBeenCalled();
      await view.onClose();
    });

    it('returns basename when file is set', () => {
      const view = createView();
      const file = new TFile();
      file.basename = 'my-drawing';
      view.file = file;

      const result = view.getDisplayText();

      expect(result).toBe('my-drawing');
    });

    it('returns Drawing when file is null', () => {
      const view = createView();
      view.file = null;

      const result = view.getDisplayText();

      expect(result).toBe('Drawing');
    });

    it('returns pencil as the icon', () => {
      const view = createView();

      const result = view.getIcon();

      expect(result).toBe('pencil');
    });
  });

  describe('detectEmbedded', () => {
    it('mounts a drawing container when an ancestor has the canvas-node-content class', async () => {
      const view = createView();
      const wrapper = document.createElement('div');
      wrapper.classList.add('canvas-node-content');
      wrapper.appendChild(view.contentEl);

      await view.onOpen();

      // Embedded views go straight to edit mode with a drawing container
      expect(view.contentEl.querySelector('.blackboard-drawing-container')).not.toBeNull();
    });

    it('mounts an engine when no ancestor has the canvas-node-content class', async () => {
      const view = createView();

      await view.onOpen();

      expect((view as any).engine).not.toBeNull();
    });
  });

  describe('hideCanvasBlocker', () => {
    it('hides the blocker element when canvas-node ancestor exists', async () => {
      const view = createView();
      const canvasNode = document.createElement('div');
      canvasNode.classList.add('canvas-node');
      const canvasNodeContent = document.createElement('div');
      canvasNodeContent.classList.add('canvas-node-content');
      const blocker = document.createElement('div');
      blocker.classList.add('canvas-node-content-blocker');
      canvasNode.appendChild(blocker);
      canvasNode.appendChild(canvasNodeContent);
      canvasNodeContent.appendChild(view.contentEl);
      document.body.appendChild(canvasNode);

      await view.onOpen();

      expect(blocker.style.display).toBe('none');
      document.body.removeChild(canvasNode);
    });

    it('removes Canvas node click guards when the embedded view closes', async () => {
      const view = createView();
      const canvasNode = document.createElement('div');
      canvasNode.classList.add('canvas-node');
      const canvasNodeContent = document.createElement('div');
      canvasNodeContent.classList.add('canvas-node-content');
      canvasNode.appendChild(canvasNodeContent);
      canvasNodeContent.appendChild(view.contentEl);
      document.body.appendChild(canvasNode);
      const remove = vi.spyOn(canvasNode, 'removeEventListener');

      await view.onOpen();
      await view.onClose();

      expect(remove).toHaveBeenCalledWith('click', expect.any(Function), true);
      expect(remove).toHaveBeenCalledWith('dblclick', expect.any(Function), true);
      remove.mockRestore();
      canvasNode.remove();
    });

    it('does nothing when no canvas-node ancestor exists', async () => {
      const view = createView();

      await view.onOpen();

      expect(view.contentEl.parentElement).toBeNull();
    });
  });

  describe('onOpen', () => {
    it('enters edit mode immediately (always-live canvas)', async () => {
      const view = createView();

      await view.onOpen();

      expect((view as any).editing).toBe(true);
    });

    it('enters edit mode when embedded too (no preview)', async () => {
      const view = createView();
      const wrapper = document.createElement('div');
      wrapper.classList.add('canvas-node-content');
      wrapper.appendChild(view.contentEl);

      await view.onOpen();

      expect((view as any).editing).toBe(true);
      expect(view.contentEl.querySelector('.blackboard-drawing-container')).not.toBeNull();
    });
  });

  describe('enterEditMode', () => {
    it('is idempotent when called twice', async () => {
      const view = createView();
      await view.onOpen();
      const engineBefore = (view as any).engine;

      (view as any).enterEditMode();

      expect((view as any).engine).toBe(engineBefore);
    });

    it('loads strokes from fileData during enter', async () => {
      const mockStrokes = [{ id: 's1', tool: 'pen', color: '#fff', size: 2, opacity: 1, points: [[0, 0, 0.5]], hasPressure: false, timestamp: 1 }];
      vi.mocked(deserialize).mockReturnValueOnce({
        file: { version: 2, width: 800, height: 600, strokes: mockStrokes, background: { color: 'transparent' }, viewport: { x: 0, y: 0, zoom: 1 }, settings: { smoothing: 0.5, streamline: 0.5 } },
        warnings: [],
        readonly: false,
      });
      const view = createView();
      (view as any).fileData = '{"version":2}';

      await view.onOpen();

      expect(deserialize).toHaveBeenCalledWith('{"version":2}');
    });

    it('fills the pane in the standalone view instead of sizing to the saved file', async () => {
      vi.mocked(deserialize).mockReturnValueOnce({
        file: { version: 3, width: 1024, height: 768, strokes: [], background: { color: 'transparent' }, settings: { smoothing: 0.5, streamline: 0.5 } },
        warnings: [],
        readonly: false,
      });
      const view = createView();
      (view as any).fileData = '{"version":3}';

      await view.onOpen();

      const dc = (view as any).drawingContainer as HTMLElement;
      // Standalone surface fills the pane (jsdom: 800x600 fallback), not the saved 1024x768.
      expect(dc.style.width).not.toBe('1024px');
      // Infinite-canvas model: fit content into the pane via the view transform (no centre-at-scale-1).
      expect((view as any).engine.setDisplaySize).toHaveBeenCalled();
      expect((view as any).engine.refitToContent).toHaveBeenCalled();
      expect((view as any).engine.centerInBox).not.toHaveBeenCalled();
    });

    it('uses default 800x600 when no fileData', async () => {
      const view = createView();

      await view.onOpen();

      const dc = (view as any).drawingContainer as HTMLElement;
      expect(dc.style.width).toBe('800px');
      expect(dc.style.height).toBe('600px');
    });
  });

  describe('shared tool state', () => {
    it('wires the engine to the injected shared ToolManager', async () => {
      const shared = { setDefaults: vi.fn(), activeTool: 'highlighter', activeSize: 30, activeColor: '#ff0000', activeOpacity: 0.3, setTool: vi.fn(), setColor: vi.fn(), setSize: vi.fn() };
      const view = createViewWith(undefined, shared);

      await view.onOpen();

      expect((view as any).engine.toolManager).toBe(shared);
    });

    it('does NOT re-seed the shared manager on mount (no setDefaults, keeps the live selection)', async () => {
      const shared = { setDefaults: vi.fn(), activeTool: 'highlighter', activeSize: 30, activeColor: '#ff0000', activeOpacity: 0.3, setTool: vi.fn(), setColor: vi.fn(), setSize: vi.fn() };
      const view = createViewWith(undefined, shared);

      await view.onOpen();

      expect(shared.setDefaults).not.toHaveBeenCalled();
      // The live selection survives opening the file.
      expect((view as any).engine.toolManager.activeTool).toBe('highlighter');
    });
  });

  describe('getViewData', () => {
    it('serializes strokes with version 3 and dimensions', async () => {
      const view = createView();
      await view.onOpen();

      view.getViewData();

      expect(serialize).toHaveBeenCalledTimes(1);
      const callArg = vi.mocked(serialize).mock.calls[0][0];
      expect(callArg.version).toBe(3);
      expect(callArg.width).toBe(800);
      expect(callArg.height).toBe(600);
    });

    it('returns cached fileData when engine is null', () => {
      const view = createView();
      (view as any).fileData = 'cached-data';

      const result = view.getViewData();

      expect(result).toBe('cached-data');
    });
  });

  describe('setViewData', () => {
    it('pushes deserialized strokes into the engine and fits the standalone surface to its content', async () => {
      const mockStrokes = [{ id: 's1', tool: 'pen', color: '#fff', size: 2, opacity: 1, points: [[0, 0, 0.5]], hasPressure: false, timestamp: 1 }];
      vi.mocked(deserialize).mockReturnValue({
        file: { version: 3, width: 1024, height: 768, strokes: mockStrokes, background: { color: 'transparent' }, settings: { smoothing: 0.5, streamline: 0.5 } },
        warnings: [],
        readonly: false,
      });
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      engine.strokeManager.strokes = [];

      view.setViewData('{"version":3}', false);

      expect(engine.strokeManager.strokes.length).toBe(1);
      // Standalone view fits content into the pane instead of sizing to the saved dimensions.
      expect(engine.refitToContent).toHaveBeenCalled();
      expect(engine.setCanvasSize).not.toHaveBeenCalledWith(1024, 768);
    });

    it('sizes the standalone container to the pane, not the saved dimensions', async () => {
      vi.mocked(deserialize).mockReturnValue({
        file: { version: 3, width: 1920, height: 1080, strokes: [], background: { color: 'transparent' }, settings: { smoothing: 0.5, streamline: 0.5 } },
        warnings: [],
        readonly: false,
      });
      const view = createView();
      await view.onOpen();

      view.setViewData('{"version":3}', false);

      const dc = (view as any).drawingContainer as HTMLElement;
      // jsdom has no layout (pane client size 0), so the box falls back to 800x600. The
      // point is that it is NOT the saved 1920x1080.
      expect(dc.style.width).not.toBe('1920px');
      expect(dc.style.width).toBe('800px');
      expect(dc.style.height).toBe('600px');
    });

    it('resets stroke manager when clear flag is true', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;

      view.setViewData('{"version":2}', true);

      expect(engine.strokeManager.reset).toHaveBeenCalled();
    });

    it('handles corrupt JSON without throwing', async () => {
      vi.mocked(deserialize).mockImplementationOnce(() => { throw new Error('bad json'); });
      const view = createView();
      await view.onOpen();

      expect(() => view.setViewData('not-json', false)).not.toThrow();
    });
  });

  describe('clear', () => {
    it('resets the stroke manager', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;

      view.clear();

      expect(engine.strokeManager.reset).toHaveBeenCalledTimes(1);
    });
  });

  describe('onClose', () => {
    it('destroys engine and cleans up resources', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;

      await view.onClose();

      expect(engine.destroy).toHaveBeenCalledTimes(1);
    });

    it('handles close before open (no engine)', async () => {
      const view = createView();

      await view.onClose();

      expect((view as any).engine).toBeNull();
    });
  });

  describe('eraseSegment', () => {
    it('does nothing when engine is null', () => {
      const view = createView();
      // The rubber eraser with no engine must be a no-op, not a crash.
      expect(() => (view as any).eraseSegment(10, 10)).not.toThrow();
    });

    it('one eraser drag becomes one undo step', async () => {
      // This file stubs geometry to "never hit"; force real hits for the eraser assertions.
      const geometry = await import('../src/domain/geometry');
      // Distance to the eraser's start point, so only the point at the sweep is hit.
      vi.mocked(geometry.distToSegment).mockImplementation((px, _py, ax) => Math.abs(px - ax));
      vi.mocked(geometry.segmentDistance).mockReturnValue(100);

      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      engine.toolManager.activeTool = 'eraser';
      engine.strokeManager.strokes = [{
        id: 's1', tool: 'pen', color: '#fff', size: 2, opacity: 1,
        points: [[0, 10, 0.5], [20, 10, 0.5], [40, 10, 0.5], [60, 10, 0.5], [80, 10, 0.5]],
        hasPressure: false, timestamp: 0,
      }];
      const dc = (view as any).drawingContainer as HTMLElement;

      const down = new PointerEvent('pointerdown', { clientX: 40, clientY: 10, bubbles: true, cancelable: true });
      Object.defineProperty(down, 'target', { value: dc, writable: false });
      document.dispatchEvent(down);
      document.dispatchEvent(new PointerEvent('pointermove', { clientX: 41, clientY: 10, bubbles: true }));
      document.dispatchEvent(new PointerEvent('pointerup', { clientX: 41, clientY: 10, bubbles: true }));

      // The middle of the stroke is cut out; the sides survive.
      expect(engine.strokeManager.setStrokes).toHaveBeenCalled();
      const last = engine.strokeManager.setStrokes.mock.calls.at(-1)[0];
      expect(last).toHaveLength(2);
      // Exactly one history commit for the whole drag, not one per pointer move.
      expect(engine.strokeManager.commitReplace).toHaveBeenCalledTimes(1);
    });
  });

  describe('keyboard undo (Ctrl/Cmd+Z)', () => {
    function pressScope(view: BlackboardView, key: string, modifiers: string[]): KeyboardEvent {
      const scope = (view as any).scope;
      const handler = scope.handlers.find((h: any) =>
        h.key === key && h.modifiers?.length === modifiers.length && modifiers.every((m) => h.modifiers.includes(m)));
      const evt = new KeyboardEvent('keydown', { key, ctrlKey: true, cancelable: true });
      handler.func(evt, {});
      return evt;
    }

    it('registers separate stroke and conversion undo/redo shortcuts on the view scope', async () => {
      const view = createView();
      await view.onOpen();

      const scope = (view as any).scope;
      const combos = scope.handlers.map((h: any) => `${h.modifiers.join('+')}:${h.key}`);
      expect(combos).toContain('Mod:z');
      expect(combos).toContain('Mod:y');
      expect(combos).toContain('Mod+Shift:z');
      expect(combos).toContain('Mod+Shift:y');
    });

    it('Mod+Z undoes the last stroke', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;

      pressScope(view, 'z', ['Mod']);

      expect(engine.strokeManager.undo).toHaveBeenCalledTimes(1);
      expect(engine.strokeManager.redo).not.toHaveBeenCalled();
    });

    it('Mod+Y redoes a stroke without modifying conversion history', async () => {
      const conversionHistory = { undo: vi.fn(), redo: vi.fn() };
      const view = createViewWith(undefined, undefined, DEFAULT_PLUGIN_SETTINGS, conversionHistory);
      await view.onOpen();
      const engine = (view as any).engine;

      pressScope(view, 'y', ['Mod']);

      expect(engine.strokeManager.undo).not.toHaveBeenCalled();
      expect(engine.strokeManager.redo).toHaveBeenCalledTimes(1);
      expect(conversionHistory.undo).not.toHaveBeenCalled();
      expect(conversionHistory.redo).not.toHaveBeenCalled();
    });

    it('Mod+Shift+Z undoes a conversion and Mod+Shift+Y redoes it', async () => {
      const conversionHistory = { undo: vi.fn(), redo: vi.fn() };
      const view = createViewWith(undefined, undefined, DEFAULT_PLUGIN_SETTINGS, conversionHistory);
      await view.onOpen();
      const engine = (view as any).engine;

      pressScope(view, 'z', ['Mod', 'Shift']);
      pressScope(view, 'y', ['Mod', 'Shift']);

      expect(conversionHistory.undo).toHaveBeenCalledTimes(1);
      expect(conversionHistory.redo).toHaveBeenCalledTimes(1);
      expect(engine.strokeManager.undo).not.toHaveBeenCalled();
      expect(engine.strokeManager.redo).not.toHaveBeenCalled();
    });

    it('Mod+Z never falls back to conversion history when there is no stroke to undo', async () => {
      const conversionHistory = { undo: vi.fn(), redo: vi.fn() };
      const view = createViewWith(undefined, undefined, DEFAULT_PLUGIN_SETTINGS, conversionHistory);
      await view.onOpen();
      const engine = (view as any).engine;
      engine.strokeManager.canUndo.mockReturnValue(false);

      pressScope(view, 'z', ['Mod']);

      expect(engine.strokeManager.undo).not.toHaveBeenCalled();
      expect(conversionHistory.undo).not.toHaveBeenCalled();
      expect(conversionHistory.redo).not.toHaveBeenCalled();
    });

    it('Mod+Y never falls back to conversion history when there is no stroke to redo', async () => {
      const conversionHistory = { undo: vi.fn(), redo: vi.fn() };
      const view = createViewWith(undefined, undefined, DEFAULT_PLUGIN_SETTINGS, conversionHistory);
      await view.onOpen();
      const engine = (view as any).engine;
      engine.strokeManager.canRedo.mockReturnValue(false);

      pressScope(view, 'y', ['Mod']);

      expect(engine.strokeManager.redo).not.toHaveBeenCalled();
      expect(conversionHistory.undo).not.toHaveBeenCalled();
      expect(conversionHistory.redo).not.toHaveBeenCalled();
    });

    it('Mod+Z undoes a stroke without modifying conversion history', async () => {
      const conversionHistory = { undo: vi.fn(), redo: vi.fn() };
      const view = createViewWith(undefined, undefined, DEFAULT_PLUGIN_SETTINGS, conversionHistory);
      await view.onOpen();
      const engine = (view as any).engine;

      pressScope(view, 'z', ['Mod']);

      expect(engine.strokeManager.undo).toHaveBeenCalledTimes(1);
      expect(conversionHistory.undo).not.toHaveBeenCalled();
      expect(conversionHistory.redo).not.toHaveBeenCalled();
    });

    it('keeps native undo in text fields inside the Blackboard pane', async () => {
      const conversionHistory = { undo: vi.fn(), redo: vi.fn() };
      const view = createViewWith(undefined, undefined, DEFAULT_PLUGIN_SETTINGS, conversionHistory);
      await view.onOpen();
      const engine = (view as any).engine;
      const input = document.createElement('input');
      (view as any).contentEl.appendChild(input);
      const scope = (view as any).scope;
      const handler = scope.handlers.find((entry: any) =>
        entry.key === 'z' && entry.modifiers?.length === 1 && entry.modifiers[0] === 'Mod');
      const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true });
      Object.defineProperty(event, 'target', { value: input });

      expect(handler.func(event, {})).toBe(true);
      expect(engine.strokeManager.undo).not.toHaveBeenCalled();
      expect(conversionHistory.undo).not.toHaveBeenCalled();
    });

    it('document fallback applies the new mapping only while Blackboard is active', async () => {
      const conversionHistory = { undo: vi.fn(), redo: vi.fn() };
      const view = createViewWith(undefined, undefined, DEFAULT_PLUGIN_SETTINGS, conversionHistory);
      await view.onOpen();
      const engine = (view as any).engine;
      (view as any).app = { workspace: { getActiveViewOfType: () => view } };

      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
      }));
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'z', code: 'KeyZ', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true,
      }));
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'y', code: 'KeyY', ctrlKey: true, bubbles: true, cancelable: true,
      }));
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'y', code: 'KeyY', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true,
      }));

      expect(engine.strokeManager.undo).toHaveBeenCalledTimes(1);
      expect(engine.strokeManager.redo).toHaveBeenCalledTimes(1);
      expect(conversionHistory.undo).toHaveBeenCalledTimes(1);
      expect(conversionHistory.redo).toHaveBeenCalledTimes(1);

      (view as any).app = { workspace: { getActiveViewOfType: () => null } };
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
      }));
      expect(engine.strokeManager.undo).toHaveBeenCalledTimes(1);
      await view.onClose();
    });

    it('stops a later Obsidian listener after routing drawing undo exactly once', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      (view as any).app = { workspace: { getActiveViewOfType: () => view } };
      const globalCommand = vi.fn();
      document.addEventListener('keydown', globalCommand, { capture: true, once: true });

      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
      }));

      expect(engine.strokeManager.undo).toHaveBeenCalledOnce();
      expect(globalCommand).not.toHaveBeenCalled();
      document.removeEventListener('keydown', globalCommand, true);
      await view.onClose();
    });

    it('scope and document handlers cannot execute one shortcut twice', async () => {
      const conversionHistory = { undo: vi.fn(), redo: vi.fn() };
      const view = createViewWith(undefined, undefined, DEFAULT_PLUGIN_SETTINGS, conversionHistory);
      await view.onOpen();
      (view as any).app = { workspace: { getActiveViewOfType: () => view } };
      const handler = (view as any).scope.handlers.find((entry: any) =>
        entry.key === 'z' && entry.modifiers?.length === 2 &&
        entry.modifiers.includes('Mod') && entry.modifiers.includes('Shift'));
      const event = new KeyboardEvent('keydown', {
        key: 'z',
        code: 'KeyZ',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });

      handler.func(event, {});
      document.dispatchEvent(event);

      expect(conversionHistory.undo).toHaveBeenCalledTimes(1);
      await view.onClose();
    });
  });

  describe('document pointer listeners', () => {
    it('handles pointerdown inside drawing container', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      const event = new PointerEvent('pointerdown', {
        clientX: 50,
        clientY: 50,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, 'target', { value: dc, writable: false });

      document.dispatchEvent(event);

      expect(engine.beginStroke).toHaveBeenCalled();
    });

    it('passes an [x, y, pressure] point to addPoint on pointerdown', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      const downEvent = new PointerEvent('pointerdown', {
        clientX: 50, clientY: 50, bubbles: true, cancelable: true,
      });
      Object.defineProperty(downEvent, 'target', { value: dc, writable: false });
      document.dispatchEvent(downEvent);

      // addPoint receives a three-number [x, y, pressure] point
      expect(engine.addPoint).toHaveBeenCalled();
      const point = engine.addPoint.mock.calls[0][0];
      expect(point).toHaveLength(3);
      expect(typeof point[0]).toBe('number');
      expect(typeof point[1]).toBe('number');
      expect(typeof point[2]).toBe('number');
    });

    it('ignores pointerdown outside drawing container', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;

      const outsideEl = document.createElement('div');
      document.body.appendChild(outsideEl);

      const event = new PointerEvent('pointerdown', {
        clientX: 50,
        clientY: 50,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, 'target', { value: outsideEl, writable: false });

      document.dispatchEvent(event);

      expect(engine.beginStroke).not.toHaveBeenCalled();
      document.body.removeChild(outsideEl);
    });

    it('handles pointermove during active stroke', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      // Start stroke
      const downEvent = new PointerEvent('pointerdown', {
        clientX: 50, clientY: 50, bubbles: true, cancelable: true,
      });
      Object.defineProperty(downEvent, 'target', { value: dc, writable: false });
      document.dispatchEvent(downEvent);

      // Move
      const moveEvent = new PointerEvent('pointermove', {
        clientX: 60, clientY: 60, bubbles: true, cancelable: true,
      });
      document.dispatchEvent(moveEvent);

      expect(engine.addPoint).toHaveBeenCalled();
    });

    it('ignores pointermove when no stroke is active', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;

      const moveEvent = new PointerEvent('pointermove', {
        clientX: 60, clientY: 60, bubbles: true, cancelable: true,
      });
      document.dispatchEvent(moveEvent);

      expect(engine.addPoint).not.toHaveBeenCalled();
    });

    it('handles pointerup to end stroke', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;
      const saveSpy = vi.spyOn(view, 'requestSave');

      // Start stroke
      const downEvent = new PointerEvent('pointerdown', {
        clientX: 50, clientY: 50, bubbles: true, cancelable: true,
      });
      Object.defineProperty(downEvent, 'target', { value: dc, writable: false });
      document.dispatchEvent(downEvent);

      // End stroke
      const upEvent = new PointerEvent('pointerup', {
        clientX: 50, clientY: 50, bubbles: true,
      });
      document.dispatchEvent(upEvent);

      expect(engine.endStroke).toHaveBeenCalled();
      expect(saveSpy).toHaveBeenCalled();
    });

    it('ignores pointerup when no stroke is active', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;

      const upEvent = new PointerEvent('pointerup', {
        clientX: 50, clientY: 50, bubbles: true,
      });
      document.dispatchEvent(upEvent);

      expect(engine.endStroke).not.toHaveBeenCalled();
    });

    it('eraser tool does not begin/end stroke', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      engine.toolManager.activeTool = 'eraser';
      const dc = (view as any).drawingContainer as HTMLElement;

      const downEvent = new PointerEvent('pointerdown', {
        clientX: 50, clientY: 50, bubbles: true, cancelable: true,
      });
      Object.defineProperty(downEvent, 'target', { value: dc, writable: false });
      document.dispatchEvent(downEvent);

      expect(engine.beginStroke).not.toHaveBeenCalled();
    });

  });

  describe('resize handle touch passthrough', () => {
    it('does not intercept touch events on canvas-node-resize-handle elements', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      // Create a resize handle inside the drawing container (simulating Obsidian's canvas)
      const resizeHandle = document.createElement('div');
      resizeHandle.classList.add('canvas-node-resize-handle');
      dc.appendChild(resizeHandle);

      const downEvent = new PointerEvent('pointerdown', {
        clientX: 50, clientY: 50, bubbles: true, cancelable: true,
        pointerType: 'touch',
      });
      Object.defineProperty(downEvent, 'target', { value: resizeHandle, writable: false });
      document.dispatchEvent(downEvent);

      expect(engine.beginStroke).not.toHaveBeenCalled();
      expect((view as any).strokeActive).toBe(false);
    });

    it('does not intercept touch events on children of resize handles', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      const resizeHandle = document.createElement('div');
      resizeHandle.classList.add('canvas-node-resize-handle');
      const child = document.createElement('span');
      resizeHandle.appendChild(child);
      dc.appendChild(resizeHandle);

      const downEvent = new PointerEvent('pointerdown', {
        clientX: 50, clientY: 50, bubbles: true, cancelable: true,
        pointerType: 'touch',
      });
      Object.defineProperty(downEvent, 'target', { value: child, writable: false });
      document.dispatchEvent(downEvent);

      expect(engine.beginStroke).not.toHaveBeenCalled();
    });

    it('sets touch-action to pan-x pan-y in embedded mode for resize gestures', async () => {
      const view = createView();
      const wrapper = document.createElement('div');
      wrapper.classList.add('canvas-node-content');
      wrapper.appendChild(view.contentEl);

      await view.onOpen();

      const dc = (view as any).drawingContainer as HTMLElement;
      expect(dc.style.touchAction).toBe('pan-x pan-y');
    });

    it('sets touch-action to none in standalone mode', async () => {
      const view = createView();

      await view.onOpen();

      const dc = (view as any).drawingContainer as HTMLElement;
      expect(dc.style.touchAction).toBe('none');
    });
  });

  describe('palm touch keyboard prevention', () => {
    it('prevents default on touch pointerdown events on the drawing container', async () => {
      const view = createView();
      await view.onOpen();

      const container = view.contentEl.querySelector('.blackboard-drawing-container') as HTMLElement;
      const event = new PointerEvent('pointerdown', {
        pointerType: 'touch',
        cancelable: true,
        bubbles: true,
      });
      container.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
    });

    it('does not prevent default on pen pointerdown events', async () => {
      const view = createView();
      await view.onOpen();

      const container = view.contentEl.querySelector('.blackboard-drawing-container') as HTMLElement;
      const event = new PointerEvent('pointerdown', {
        pointerType: 'pen',
        cancelable: true,
        bubbles: true,
      });
      container.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
    });

    it('prevents touchstart default in embedded mode', async () => {
      const view = createView();
      const wrapper = document.createElement('div');
      wrapper.classList.add('canvas-node-content');
      wrapper.appendChild(view.contentEl);

      await view.onOpen();

      const container = view.contentEl.querySelector('.blackboard-drawing-container') as HTMLElement;
      const event = new TouchEvent('touchstart', {
        cancelable: true,
        bubbles: true,
      });
      container.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
    });

    it('prevents touchstart default in standalone mode too (defuses iPadOS Scribble)', async () => {
      const view = createView();
      await view.onOpen();

      const container = view.contentEl.querySelector('.blackboard-drawing-container') as HTMLElement;
      const event = new TouchEvent('touchstart', {
        cancelable: true,
        bubbles: true,
      });
      container.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
    });

    // A standalone Blackboard must never trigger Scribble, so the guard extends from the
    // drawing container to the surrounding contentEl margins. jsdom only verifies the
    // preventDefault wiring; real Scribble behaviour near the pane edges needs an iPad.
    it('prevents touchstart on the standalone contentEl margin outside the drawing container', async () => {
      const view = createView();
      await view.onOpen();

      // Target is contentEl itself (the centred margin around the drawing), NOT the inner
      // drawing container, so only the contentEl-level guard can prevent default.
      const event = new TouchEvent('touchstart', { cancelable: true, bubbles: true });
      Object.defineProperty(event, 'target', { value: view.contentEl, writable: false });
      view.contentEl.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
    });

    it('prevents touchmove on the standalone contentEl margin', async () => {
      const view = createView();
      await view.onOpen();

      const event = new TouchEvent('touchmove', { cancelable: true, bubbles: true });
      view.contentEl.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
    });

    it('removes the standalone contentEl guard on close (no leak)', async () => {
      const view = createView();
      await view.onOpen();
      await view.onClose();

      const event = new TouchEvent('touchstart', { cancelable: true, bubbles: true });
      view.contentEl.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
    });
  });

  // The standalone view fits its content to the pane on open until the user interacts.
  describe('fit-to-content on open (infinite canvas)', () => {
    it('fits the loaded content into the pane on open while userInteracted is false', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;

      expect((view as any).userInteracted).toBe(false);
      expect(engine.setDisplaySize).toHaveBeenCalled();
      expect(engine.refitToContent).toHaveBeenCalled();
      expect(engine.resizeBox).not.toHaveBeenCalled();
    });

    it('never zooms a drawing in past 1:1 when it opens (only shrinks a big one to fit)', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;

      const args = engine.refitToContent.mock.calls.at(-1);
      expect(args[2]).toBe(1);
    });

    it('preserves the view (resizeBox, no re-fit) once userInteracted is true', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      engine.setDisplaySize.mockClear();
      engine.refitToContent.mockClear();
      engine.resizeBox.mockClear();

      // Simulate the user having panned/zoomed/drawn, then a pane resize.
      (view as any).userInteracted = true;
      Object.defineProperty(view.contentEl, 'clientWidth', { configurable: true, value: 640 });
      Object.defineProperty(view.contentEl, 'clientHeight', { configurable: true, value: 480 });
      (view as any).layoutStandalone();

      expect(engine.resizeBox).toHaveBeenCalledWith(640, 480);
      expect(engine.refitToContent).not.toHaveBeenCalled();
      expect(engine.setDisplaySize).not.toHaveBeenCalled();
    });

    it('coalesces 100 repeated same-size tab layouts without invalidating the surface', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      (view as any).userInteracted = true;
      engine.resizeBox.mockClear();
      const started = performance.now();

      for (let i = 0; i < 100; i++) (view as any).layoutStandalone();

      const elapsed = performance.now() - started;
      expect(elapsed).toBeLessThan(10);
      expect(engine.resizeBox).not.toHaveBeenCalled();
      await view.onClose();
    });

    it('keeps the last real backing size while a tab is hidden at 0×0', async () => {
      const view = createView();
      Object.defineProperty(view.contentEl, 'clientWidth', { configurable: true, value: 900 });
      Object.defineProperty(view.contentEl, 'clientHeight', { configurable: true, value: 700 });
      await view.onOpen();
      const engine = (view as any).engine;
      engine.setDisplaySize.mockClear();
      engine.refitToContent.mockClear();
      engine.resizeBox.mockClear();
      Object.defineProperty(view.contentEl, 'clientWidth', { configurable: true, value: 0 });
      Object.defineProperty(view.contentEl, 'clientHeight', { configurable: true, value: 0 });

      for (let i = 0; i < 100; i++) (view as any).layoutStandalone();

      expect(engine.setDisplaySize).not.toHaveBeenCalled();
      expect(engine.refitToContent).not.toHaveBeenCalled();
      expect(engine.resizeBox).not.toHaveBeenCalled();
      expect((view as any).lastStandaloneSize).toEqual({ width: 900, height: 700 });
      await view.onClose();
    });

    it('stress-switches four same-size boards 400 times without redundant layouts', async () => {
      const views = Array.from({ length: 4 }, () => createView());
      for (const view of views) {
        Object.defineProperty(view.contentEl, 'clientWidth', { configurable: true, value: 800 });
        Object.defineProperty(view.contentEl, 'clientHeight', { configurable: true, value: 600 });
        await view.onOpen();
        const engine = (view as any).engine;
        engine.setDisplaySize.mockClear();
        engine.refitToContent.mockClear();
        engine.resizeBox.mockClear();
      }

      for (let transition = 0; transition < 100; transition++) {
        for (const view of views) (view as any).layoutStandalone();
      }

      for (const view of views) {
        const engine = (view as any).engine;
        expect(engine.setDisplaySize).not.toHaveBeenCalled();
        expect(engine.refitToContent).not.toHaveBeenCalled();
        expect(engine.resizeBox).not.toHaveBeenCalled();
        await view.onClose();
      }
    });

    it('does not give contentEl an overflow:auto scroll model', async () => {
      const view = createView();
      await view.onOpen();

      expect(view.contentEl.style.overflow).not.toBe('auto');
    });
  });

  // Gesture arbitration: the pen draws, a finger navigates.
  describe('pan/zoom navigation (infinite canvas)', () => {
    function downAt(target: HTMLElement, x: number, y: number, pointerType: string, pointerId = 1) {
      const e = new PointerEvent('pointerdown', { clientX: x, clientY: y, pointerType, pointerId, bubbles: true, cancelable: true });
      Object.defineProperty(e, 'target', { value: target, writable: false });
      document.dispatchEvent(e);
      return e;
    }
    function moveAt(x: number, y: number, pointerType: string, pointerId = 1) {
      const e = new PointerEvent('pointermove', { clientX: x, clientY: y, pointerType, pointerId, bubbles: true, cancelable: true });
      document.dispatchEvent(e);
      return e;
    }
    function upAt(x: number, y: number, pointerType: string, pointerId = 1) {
      const e = new PointerEvent('pointerup', { clientX: x, clientY: y, pointerType, pointerId, bubbles: true, cancelable: true });
      document.dispatchEvent(e);
      return e;
    }

    function cancelAt(x: number, y: number, pointerType: string, pointerId = 1) {
      const e = new PointerEvent('pointercancel', { clientX: x, clientY: y, pointerType, pointerId, bubbles: true, cancelable: true });
      document.dispatchEvent(e);
      return e;
    }

    it('restores pointer, drawing, navigation, zoom, tools and shortcuts after Markdown return', async () => {
      const manager = new SurfaceManager();
      const conversionHistory = { undo: vi.fn(), redo: vi.fn() };
      const view = createViewWith(
        manager,
        undefined,
        DEFAULT_PLUGIN_SETTINGS,
        conversionHistory,
      );
      const boardLeaf = document.body.createDiv({ cls: 'workspace-leaf mod-active' });
      const boardContent = boardLeaf.createDiv({ cls: 'view-content' });
      boardContent.appendChild(view.contentEl);
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;
      const surface = (view as any).surface;

      // Conversion itself leaves the board mounted. Consulting Markdown moves the active view
      // away; returning must resolve the same live surface without recreating its engine.
      boardLeaf.removeClass('mod-active');
      const noteLeaf = document.body.createDiv({ cls: 'workspace-leaf mod-active' });
      const noteContent = noteLeaf.createDiv({ cls: 'view-content' });
      manager.activateForView(noteContent);
      expect(manager.getActive()).toBeNull();
      noteLeaf.remove();
      boardLeaf.addClass('mod-active');
      manager.activateForView(boardContent);
      expect(manager.getActive()).toBe(surface);
      expect((view as any).engine).toBe(engine);

      surface.setTool('highlighter');
      surface.setColor('#ff0000');
      surface.setSize(8);
      expect(engine.toolManager.setTool).toHaveBeenCalledWith('highlighter');
      expect(engine.toolManager.setColor).toHaveBeenCalledWith('#ff0000');
      expect(engine.toolManager.setSize).toHaveBeenCalledWith(8);

      downAt(dc, 30, 30, 'pen', 41);
      moveAt(45, 40, 'pen', 41);
      upAt(45, 40, 'pen', 41);
      expect(engine.beginStroke).toHaveBeenCalledWith('pen');
      expect(engine.addPoint).toHaveBeenCalled();
      expect(engine.endStroke).toHaveBeenCalledTimes(1);

      const pan = new WheelEvent('wheel', {
        deltaX: 12, deltaY: -18, bubbles: true, cancelable: true,
      });
      dc.dispatchEvent(pan);
      expect(engine.panBy).toHaveBeenCalledWith(-12, 18);
      surface.zoomIn();
      surface.zoomOut();
      surface.resetView();
      expect(engine.zoomBy).toHaveBeenNthCalledWith(1, 1.25);
      expect(engine.zoomBy).toHaveBeenNthCalledWith(2, 0.8);
      expect(engine.refitToContent).toHaveBeenCalled();

      document.dispatchEvent(new KeyboardEvent('keydown', {
        code: 'KeyZ', key: 'z', bubbles: true, cancelable: true,
      }));
      downAt(dc, 100, 100, 'mouse', 42);
      moveAt(125, 100, 'mouse', 42);
      upAt(125, 100, 'mouse', 42);
      document.dispatchEvent(new KeyboardEvent('keyup', {
        code: 'KeyZ', key: 'z', bubbles: true,
      }));
      expect(engine.zoomAt).toHaveBeenCalled();

      const scope = (view as any).scope;
      const press = (key: string, modifiers: string[]) => {
        const handler = scope.handlers.find((entry: any) =>
          entry.key === key &&
          entry.modifiers?.length === modifiers.length &&
          modifiers.every((modifier) => entry.modifiers.includes(modifier)));
        handler.func(new KeyboardEvent('keydown', { key, ctrlKey: true }), {});
      };
      press('z', ['Mod']);
      press('y', ['Mod']);
      press('z', ['Mod', 'Shift']);
      press('y', ['Mod', 'Shift']);
      expect(engine.strokeManager.undo).toHaveBeenCalledTimes(1);
      expect(engine.strokeManager.redo).toHaveBeenCalledTimes(1);
      expect(conversionHistory.undo).toHaveBeenCalledTimes(1);
      expect(conversionHistory.redo).toHaveBeenCalledTimes(1);

      await view.onClose();
      boardLeaf.remove();
    });

    it('a finger touch the system cancels (pointercancel) does not block later pen strokes', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      // iPadOS ends a resting palm / finger with pointercancel, not pointerup.
      downAt(dc, 100, 100, 'touch', 7);
      cancelAt(100, 100, 'touch', 7);
      expect((view as any).navPointers.size).toBe(0);

      downAt(dc, 50, 50, 'pen', 2);
      expect(engine.beginStroke).toHaveBeenCalledWith('pen');
      await view.onClose();
    });

    it('a palm resting while the pen draws, then cancelled, does not block the next stroke', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      downAt(dc, 300, 300, 'touch', 7);   // palm lands first (navigation pointer)
      cancelAt(300, 300, 'touch', 7);     // iPadOS cancels it as the Pencil comes down
      downAt(dc, 50, 50, 'pen', 2);
      moveAt(60, 55, 'pen', 2);
      upAt(60, 55, 'pen', 2);
      downAt(dc, 80, 80, 'pen', 2);       // the following stroke must start too

      expect(engine.beginStroke).toHaveBeenCalledTimes(2);
      await view.onClose();
    });

    it('a pen stroke the system cancels ends like a lift (kept, not stuck mid-stroke)', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      downAt(dc, 50, 50, 'pen', 2);
      moveAt(70, 60, 'pen', 2);
      cancelAt(70, 60, 'pen', 2);

      expect(engine.endStroke).toHaveBeenCalledTimes(1);
      expect((view as any).strokeActive).toBe(false);
      await view.onClose();
    });

    it('pen pointerdown begins a stroke (pen always draws, never navigates)', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      downAt(dc, 50, 50, 'pen');

      expect(engine.beginStroke).toHaveBeenCalled();
      expect(engine.panBy).not.toHaveBeenCalled();
      expect(engine.zoomAt).not.toHaveBeenCalled();
    });

    it('touch pointerdown does NOT begin a stroke (routes to navigation)', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      downAt(dc, 50, 50, 'touch');

      expect(engine.beginStroke).not.toHaveBeenCalled();
      expect((view as any).strokeActive).toBe(false);
      expect((view as any).userInteracted).toBe(true);
    });

    it('single-finger drag pans via engine.panBy with the screen-pixel delta', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      downAt(dc, 100, 100, 'touch', 1);
      moveAt(140, 75, 'touch', 1);

      expect(engine.panBy).toHaveBeenCalledWith(40, -25);
      expect(engine.beginStroke).not.toHaveBeenCalled();
    });

    it('two-finger pinch zooms via engine.zoomAt with a factor reflecting the distance change, about the midpoint', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      // Two fingers down 100px apart, centred on (100, 50).
      downAt(dc, 50, 50, 'touch', 1);
      downAt(dc, 150, 50, 'touch', 2);
      // Establish the pinch baseline distance (100) on the first move.
      moveAt(50, 50, 'touch', 1);
      engine.zoomAt.mockClear();
      // Spread finger 2 out to 200px separation -> factor 2, midpoint (100, 50).
      moveAt(250, 50, 'touch', 2);

      expect(engine.zoomAt).toHaveBeenCalled();
      const [factor, cx, cy] = engine.zoomAt.mock.calls[engine.zoomAt.mock.calls.length - 1];
      expect(factor).toBeCloseTo(2, 5);
      expect(cx).toBeCloseTo(150, 5); // midpoint of (50) and (250)
      expect(cy).toBeCloseTo(50, 5);
      expect(engine.beginStroke).not.toHaveBeenCalled();
    });

    it('ignores finger gestures while a pen stroke is active (palm rejection): finger-move does not pan', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      // Pen stroke starts.
      downAt(dc, 10, 10, 'pen', 1);
      expect((view as any).strokeActive).toBe(true);
      // A resting palm (touch) lands and moves.
      downAt(dc, 200, 200, 'touch', 2);
      moveAt(260, 260, 'touch', 2);

      expect(engine.panBy).not.toHaveBeenCalled();
    });

    it('the Pencil takes priority over a resting palm: pen-down mid-gesture draws and ends the navigation', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      // The palm is already resting (a navigation pointer).
      downAt(dc, 100, 100, 'touch', 1);
      // The Pencil comes down.
      downAt(dc, 120, 120, 'pen', 2);

      expect(engine.beginStroke).toHaveBeenCalledWith('pen');
      expect((view as any).strokeActive).toBe(true);
      expect((view as any).navPointers.size).toBe(0);

      // The palm moving and lifting neither pans nor ends the stroke.
      engine.panBy.mockClear();
      moveAt(140, 110, 'touch', 1);
      expect(engine.panBy).not.toHaveBeenCalled();
      upAt(140, 110, 'touch', 1);
      expect((view as any).strokeActive).toBe(true);
      expect(engine.endStroke).not.toHaveBeenCalled();

      upAt(130, 125, 'pen', 2);
      expect(engine.endStroke).toHaveBeenCalledTimes(1);
      await view.onClose();
    });

    it('a mouse still yields to an active finger gesture (no stroke)', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      downAt(dc, 100, 100, 'touch', 1);
      downAt(dc, 120, 120, 'mouse', 2);

      expect(engine.beginStroke).not.toHaveBeenCalled();
      upAt(100, 100, 'touch', 1);
      await view.onClose();
    });

    it('Ctrl/Cmd+wheel zooms about the cursor and prevents page scroll', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      const wheel = new WheelEvent('wheel', { clientX: 120, clientY: 80, deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true });
      Object.defineProperty(wheel, 'target', { value: dc, writable: false });
      dc.dispatchEvent(wheel);

      expect(engine.zoomAt).toHaveBeenCalled();
      const [, cx, cy] = engine.zoomAt.mock.calls[0];
      expect(cx).toBeCloseTo(120, 5);
      expect(cy).toBeCloseTo(80, 5);
      expect(wheel.defaultPrevented).toBe(true);
    });

    it('plain wheel (no modifier) does not zoom', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      const wheel = new WheelEvent('wheel', { clientX: 120, clientY: 80, deltaY: -100, bubbles: true, cancelable: true });
      Object.defineProperty(wheel, 'target', { value: dc, writable: false });
      dc.dispatchEvent(wheel);

      expect(engine.zoomAt).not.toHaveBeenCalled();
    });

    it('plain wheel / trackpad scroll pans the canvas', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      const wheel = new WheelEvent('wheel', { clientX: 120, clientY: 80, deltaX: 30, deltaY: -50, bubbles: true, cancelable: true });
      Object.defineProperty(wheel, 'target', { value: dc, writable: false });
      dc.dispatchEvent(wheel);

      expect(engine.panBy).toHaveBeenCalledWith(-30, 50);
      expect(wheel.defaultPrevented).toBe(true);
    });

    it('Z+horizontal drag uses zoomAt and never starts a drawing stroke', async () => {
      let activeSurface: unknown = null;
      let registeredSurface: unknown = null;
      const surfaceManager = {
        register: vi.fn((surface: unknown) => {
          registeredSurface = surface;
          activeSurface = surface;
        }),
        unregister: vi.fn(),
        setActive: vi.fn((surface: unknown) => { activeSurface = surface; }),
        getActive: vi.fn(() => activeSurface),
        surfaceForDocument: vi.fn(() => registeredSurface
          ? { surface: registeredSurface, el: document.body }
          : null),
        refresh: vi.fn(),
      };
      const view = createViewWith(surfaceManager, undefined);
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;
      const originalTool = engine.toolManager.activeTool;

      document.dispatchEvent(new KeyboardEvent('keydown', {
        code: 'KeyZ', key: 'z', bubbles: true, cancelable: true,
      }));
      downAt(dc, 100, 100, 'mouse', 31);
      moveAt(150, 100, 'mouse', 31);
      upAt(150, 100, 'mouse', 31);
      document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyZ', key: 'z', bubbles: true }));

      expect(engine.zoomAt).toHaveBeenCalledWith(expect.any(Number), 100, 100);
      expect(engine.beginStroke).not.toHaveBeenCalled();
      expect(engine.addPoint).not.toHaveBeenCalled();
      expect(engine.toolManager.activeTool).toBe(originalTool);
      await view.onClose();
    });

    it('restores Z zoom after startup even when the global active surface was cleared', async () => {
      let activeSurface: unknown = null;
      let registeredSurface: unknown = null;
      const surfaceManager = {
        register: vi.fn((surface: unknown) => { registeredSurface = surface; }),
        unregister: vi.fn(),
        setActive: vi.fn((surface: unknown) => { activeSurface = surface; }),
        getActive: vi.fn(() => activeSurface),
        surfaceForDocument: vi.fn(() => registeredSurface
          ? { surface: registeredSurface, el: document.body }
          : null),
        refresh: vi.fn(),
      };
      const view = createViewWith(surfaceManager, undefined);
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;
      activeSurface = null;

      document.dispatchEvent(new KeyboardEvent('keydown', {
        code: 'KeyZ', key: 'z', bubbles: true, cancelable: true,
      }));
      downAt(dc, 100, 100, 'mouse', 32);
      moveAt(135, 100, 'mouse', 32);
      upAt(135, 100, 'mouse', 32);

      expect(engine.zoomAt).toHaveBeenCalled();
      expect(engine.beginStroke).not.toHaveBeenCalled();
      expect(surfaceManager.setActive).toHaveBeenLastCalledWith(registeredSurface);
      await view.onClose();
    });

    it('keeps Z zoom working after stroke undo/redo and after returning to the tab', async () => {
      let visible = true;
      let registeredSurface: unknown = null;
      const conversionHistory = { undo: vi.fn(), redo: vi.fn() };
      const surfaceManager = {
        register: vi.fn((surface: unknown) => { registeredSurface = surface; }),
        unregister: vi.fn(),
        setActive: vi.fn(),
        getActive: vi.fn(),
        surfaceForDocument: vi.fn(() => visible && registeredSurface
          ? { surface: registeredSurface, el: document.body }
          : null),
        refresh: vi.fn(),
      };
      const view = createViewWith(
        surfaceManager,
        undefined,
        DEFAULT_PLUGIN_SETTINGS,
        conversionHistory,
      );
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      const undoHandler = (view as any).scope.handlers.find((entry: any) =>
        entry.key === 'z' && entry.modifiers?.length === 1 && entry.modifiers[0] === 'Mod');
      undoHandler.func(new KeyboardEvent('keydown', {
        key: 'z', ctrlKey: true, cancelable: true,
      }), {});
      const redoHandler = (view as any).scope.handlers.find((entry: any) =>
        entry.key === 'y' && entry.modifiers?.length === 1 && entry.modifiers[0] === 'Mod');
      redoHandler.func(new KeyboardEvent('keydown', {
        key: 'y', ctrlKey: true, cancelable: true,
      }), {});
      const undoConversionHandler = (view as any).scope.handlers.find((entry: any) =>
        entry.key === 'z' && entry.modifiers?.length === 2 &&
        entry.modifiers.includes('Mod') && entry.modifiers.includes('Shift'));
      undoConversionHandler.func(new KeyboardEvent('keydown', {
        key: 'z', ctrlKey: true, shiftKey: true, cancelable: true,
      }), {});
      const redoConversionHandler = (view as any).scope.handlers.find((entry: any) =>
        entry.key === 'y' && entry.modifiers?.length === 2 &&
        entry.modifiers.includes('Mod') && entry.modifiers.includes('Shift'));
      redoConversionHandler.func(new KeyboardEvent('keydown', {
        key: 'y', ctrlKey: true, shiftKey: true, cancelable: true,
      }), {});
      visible = false;
      const inactiveZ = new KeyboardEvent('keydown', {
        code: 'KeyZ', key: 'z', bubbles: true, cancelable: true,
      });
      document.dispatchEvent(inactiveZ);
      document.dispatchEvent(new KeyboardEvent('keyup', {
        code: 'KeyZ', key: 'z', bubbles: true,
      }));
      expect(inactiveZ.defaultPrevented).toBe(false);
      expect(engine.zoomAt).not.toHaveBeenCalled();

      visible = true;
      document.dispatchEvent(new KeyboardEvent('keydown', {
        code: 'KeyZ', key: 'z', bubbles: true, cancelable: true,
      }));
      downAt(dc, 100, 100, 'mouse', 34);
      moveAt(130, 100, 'mouse', 34);
      upAt(130, 100, 'mouse', 34);

      expect(engine.strokeManager.undo).toHaveBeenCalledTimes(1);
      expect(engine.strokeManager.redo).toHaveBeenCalledTimes(1);
      expect(conversionHistory.undo).toHaveBeenCalledTimes(1);
      expect(conversionHistory.redo).toHaveBeenCalledTimes(1);
      expect(engine.zoomAt).toHaveBeenCalledTimes(1);
      await view.onClose();
    });

    it('space+drag pans on desktop (mouse) via engine.panBy', async () => {
      const view = createView();
      document.body.appendChild(view.contentEl);
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;

      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
      downAt(dc, 100, 100, 'mouse', 1);
      moveAt(130, 90, 'mouse', 1);

      expect(engine.panBy).toHaveBeenCalledWith(30, -10);
      expect(engine.beginStroke).not.toHaveBeenCalled();
      document.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
      await view.onClose();
      view.contentEl.remove();
    });

    it('pans with Space after pressing and releasing V from a focused workspace control', async () => {
      const host = document.body.createDiv();
      const control = host.createEl('button', { text: 'Workspace tab' });
      const content = host.createDiv({ cls: 'workspace-leaf mod-active' }).createDiv({ cls: 'view-content' });
      const manager = new SurfaceManager();
      const tools = new ToolManager({ ...DEFAULT_TOOL_STATE });
      const view = createViewWith(manager, tools);
      Object.assign(view, { app: { workspace: { getActiveViewOfType: () => view } } });
      content.appendChild(view.contentEl);
      await view.onOpen();
      const toolbar = new GlobalToolbar(host, manager);
      const engine = (view as any).engine;
      const drawing = (view as any).drawingContainer as HTMLElement;
      const selection = (view as any).selectionController;
      const persist = vi.spyOn(view as any, 'persist');
      const key = (type: string, code: string, value: string) => document.activeElement!.dispatchEvent(
        new KeyboardEvent(type, { code, key: value, bubbles: true, cancelable: true }),
      );
      const mouse = (target: HTMLElement, type: string, x: number, y: number) => target.dispatchEvent(
        new PointerEvent(type, { pointerType: 'mouse', pointerId: 41, button: 0, clientX: x, clientY: y,
          bubbles: true, cancelable: true }),
      );
      const drag = () => {
        mouse(drawing, 'pointerdown', 45, 45);
        mouse(drawing, 'pointermove', 85, 65);
        mouse(drawing, 'pointerup', 85, 65);
      };
      try {
        for (const [code, value, tool] of [['Digit1', '1', 'pen'], ['Digit2', '2', 'highlighter'], ['Digit3', '3', 'eraser']]) {
          key('keydown', code, value);
          key('keyup', code, value);
          expect(tools.activeTool).toBe(tool);
          key('keydown', 'Space', ' ');
          drag();
          key('keyup', 'Space', ' ');
        }
        expect(engine.panBy.mock.calls).toEqual([[40, 20], [40, 20], [40, 20]]);
        engine.panBy.mockClear();

        control.focus();
        expect(document.activeElement).toBe(control);
        key('keydown', 'KeyV', 'v');
        key('keyup', 'KeyV', 'v');
        expect(tools.activeTool).toBe('selection');
        const pageMayScroll = key('keydown', 'Space', ' ');
        drag();
        key('keyup', 'Space', ' ');
        expect(engine.panBy).toHaveBeenCalledExactlyOnceWith(40, 20);
        expect(pageMayScroll).toBe(false);
        engine.panBy.mockClear();
        const strokes = [{
          id: 'selected', tool: 'pen', color: '#ffffff', opacity: 1, size: 2,
          points: [[40, 40, 0.5], [60, 60, 0.5]], timestamp: 1, hasPressure: false,
        }];
        engine.strokeManager.setStrokes(structuredClone(strokes));
        mouse(drawing, 'pointerdown', 25, 25);
        mouse(drawing, 'pointermove', 75, 75);
        mouse(drawing, 'pointerup', 75, 75);
        expect(selection.getSelectedIds()).toEqual(new Set(['selected']));

        key('keydown', 'Space', ' ');
        drag();
        key('keyup', 'Space', ' ');
        expect(engine.panBy).toHaveBeenCalledExactlyOnceWith(40, 20);
        expect(selection.getSelectedIds()).toEqual(new Set(['selected']));
        expect(engine.strokeManager.strokes).toEqual(strokes);
        expect(engine.strokeManager.commitReplace).not.toHaveBeenCalled();
        expect(persist).not.toHaveBeenCalled();
        mouse(drawing, 'pointerdown', 140, 140);
        mouse(drawing, 'pointerup', 140, 140);
        expect(selection.getSelectedIds().size).toBe(0);
        expect(tools.activeTool).toBe('selection');
        const editor = host.createDiv({ cls: 'cm-editor' }).createEl('div', { tabIndex: 0 });
        editor.focus();
        expect(key('keydown', 'KeyV', 'v')).toBe(true);
        key('keyup', 'KeyV', 'v');
        expect(document.activeElement).toBe(editor);
      } finally {
        toolbar.destroy();
        await view.onClose();
        host.remove();
      }
    });

    it.each(['key first', 'pointer first', 'blur', 'modal focus', 'tab switch', 'pointer cancel', 'lost capture'])(
      'pans with V without changing the selected group or persisting (%s)',
      async (exit) => {
        const manager = new SurfaceManager();
        const leaf = document.body.createDiv({ cls: 'workspace-leaf mod-active' });
        const content = leaf.createDiv({ cls: 'view-content' });
        const view = createViewWith(manager, undefined);
        content.appendChild(view.contentEl);
        await view.onOpen();
        const engine = (view as any).engine;
        const drawing = (view as any).drawingContainer as HTMLElement;
        const selection = (view as any).selectionController;
        const selectionDown = vi.spyOn(selection, 'pointerDown');
        let captured: number | null = null;
        Object.assign(drawing, {
          setPointerCapture: vi.fn((id: number) => { captured = id; }),
          hasPointerCapture: (id: number) => id === captured,
          releasePointerCapture: vi.fn(() => { captured = null; }),
        });
        const strokes = [10, 30].map((x) => ({
          id: `stroke-${x}`, groupId: 'group', tool: 'pen', color: '#ffffff', opacity: 1,
          size: 2, points: [[x, 10, 0.5], [x + 5, 15, 0.5]], timestamp: 1, hasPressure: false,
        }));
        engine.strokeManager.setStrokes(structuredClone(strokes));
        engine.toolManager.activeTool = 'selection';
        // Select just the first stroke via marquee; group expansion selects both.
        downAt(drawing, 0, 0, 'mouse');
        moveAt(20, 22, 'mouse');
        upAt(20, 22, 'mouse');
        const selected = selection.getSelectedIds();
        expect(selected).toEqual(new Set(strokes.map(({ id }) => id)));
        const persist = vi.spyOn(view as any, 'persist');
        selectionDown.mockClear();
        const space = (type: string) => drawing.dispatchEvent(
          new KeyboardEvent(type, { code: 'Space', bubbles: true, cancelable: true }),
        );
        space('keydown');
        // A pan beginning over the selected group would otherwise move or scale it.
        downAt(drawing, 23, 12, 'mouse', 7);
        moveAt(53, 17, 'mouse', 7);
        expect(engine.panBy).toHaveBeenCalledExactlyOnceWith(30, 5);
        expect(drawing.setPointerCapture).toHaveBeenCalledExactlyOnceWith(7);
        expect(selectionDown).not.toHaveBeenCalled();
        if (exit === 'key first') space('keyup');
        if (exit === 'pointer first') upAt(53, 17, 'mouse', 7);
        if (exit === 'blur') window.dispatchEvent(new Event('blur'));
        if (exit === 'pointer cancel') cancelAt(53, 17, 'mouse', 7);
        if (exit === 'lost capture') {
          captured = null;
          drawing.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 7, bubbles: true }));
        }
        if (exit === 'modal focus') {
          const modal = document.body.createDiv({ cls: 'modal-container' });
          modal.createEl('input').focus();
          modal.remove();
        }
        if (exit === 'tab switch') {
          const otherLeaf = document.body.createDiv({ cls: 'workspace-leaf mod-active' });
          leaf.removeClass('mod-active');
          manager.activateForView(otherLeaf.createDiv({ cls: 'view-content' }));
          otherLeaf.remove();
          leaf.addClass('mod-active');
          manager.activateForView(content);
        }
        moveAt(85, 100, 'mouse', 7);
        upAt(85, 100, 'mouse', 7);
        expect(engine.panBy).toHaveBeenCalledTimes(1);
        expect(captured).toBeNull();
        if (['blur', 'modal focus', 'tab switch', 'pointer cancel', 'lost capture'].includes(exit)) {
          // A fresh pointer gesture without pressing Space must not keep panning.
          downAt(drawing, 23, 12, 'mouse', 9);
          upAt(23, 12, 'mouse', 9);
          expect(engine.panBy).toHaveBeenCalledTimes(1);
          expect(selectionDown).toHaveBeenCalledOnce();
        }
        space('keyup');
        expect(selection.getSelectedIds()).toEqual(selected);
        expect(engine.strokeManager.strokes).toEqual(strokes);
        expect(engine.strokeManager.commitReplace).not.toHaveBeenCalled();
        expect(engine.beginStroke).not.toHaveBeenCalled();
        expect(persist).not.toHaveBeenCalled();
        expect(engine.toolManager.activeTool).toBe('selection');
        // Selection works again without changing tools.
        downAt(drawing, 200, 200, 'mouse', 8);
        upAt(200, 200, 'mouse', 8);
        expect(selection.getSelectedIds().size).toBe(0);
        await view.onClose();
        leaf.remove();
      },
    );

    it('Space does not page-scroll the pane while this view is active (it is the pan modifier)', async () => {
      const view = createView();
      document.body.appendChild(view.contentEl);
      await view.onOpen();
      (view as any).app = { workspace: { getActiveViewOfType: () => view } };
      const ev = new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true });
      document.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
      document.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
      await view.onClose();
      view.contentEl.remove();
    });

    it('Space still types normally in a text field and when another view is active', async () => {
      const view = createView();
      document.body.appendChild(view.contentEl);
      await view.onOpen();
      (view as any).app = { workspace: { getActiveViewOfType: () => view } };
      const input = document.createElement('input');
      document.body.appendChild(input);
      const inField = new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true });
      input.dispatchEvent(inField);
      expect(inField.defaultPrevented).toBe(false);
      input.remove();

      (view as any).app = { workspace: { getActiveViewOfType: () => null } };
      const elsewhere = new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true });
      document.dispatchEvent(elsewhere);
      expect(elsewhere.defaultPrevented).toBe(false);
      document.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
      await view.onClose();
      view.contentEl.remove();
    });

    it('Space still types normally in a text field inside a popout window', async () => {
      const view = createView();
      document.body.appendChild(view.contentEl);
      await view.onOpen();
      (view as any).app = { workspace: { getActiveViewOfType: () => view } };
      // A popout window has its own window, document and HTMLElement class.
      const popout = new JSDOM('<!doctype html><body><input></body>');
      installInstanceOf(popout.window as any);
      const input = popout.window.document.querySelector('input')!;
      expect(input instanceof HTMLElement).toBe(false); // the cross-window case a plain instanceof misses

      const ev = new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'target', { value: input });
      document.dispatchEvent(ev);

      expect(ev.defaultPrevented).toBe(false);
      popout.window.close();
      document.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
      await view.onClose();
      view.contentEl.remove();
    });

    it('marks the pane non-scrolling (the surface fills it; navigation is the view transform)', async () => {
      const view = createView();
      await view.onOpen();
      expect(view.contentEl.classList.contains('blackboard-standalone-host')).toBe(true);
      await view.onClose();
      expect(view.contentEl.classList.contains('blackboard-standalone-host')).toBe(false);
    });

    it('navigation never persists the drawing (no write through the DocumentStore)', async () => {
      const view = createView();
      await view.onOpen();
      const engine = (view as any).engine;
      const dc = (view as any).drawingContainer as HTMLElement;
      const persistSpy = vi.spyOn(view as any, 'persist');

      downAt(dc, 100, 100, 'touch', 1);
      moveAt(140, 100, 'touch', 1);
      upAt(140, 100, 'touch', 1);

      expect(engine.panBy).toHaveBeenCalled();
      expect(persistSpy).not.toHaveBeenCalled();
    });
  });
});

describe('BlackboardView shared-document sync (one source of truth)', () => {
  function strokeOf(id: string): any {
    return { id, tool: 'pen', color: '#fff', size: 2, opacity: 1, points: [[0, 0, 0.5]], hasPressure: false, timestamp: 0 };
  }
  function fileWith(strokes: any[]): BlackboardFile {
    return { version: 3, width: 800, height: 600, strokes, background: { color: 'transparent' } };
  }
  function mkRepo(file: BlackboardFile) {
    return {
      load: vi.fn().mockResolvedValue({ file, warnings: [], readonly: false }),
      save: vi.fn().mockResolvedValue(undefined),
      writeRaw: vi.fn().mockResolvedValue(undefined),
      create: vi.fn().mockResolvedValue(''),
      exists: vi.fn().mockReturnValue(true),
      ensureFolder: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
      rename: vi.fn().mockResolvedValue(undefined),
    } as any;
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  function mountView(store: DocumentStore, repo: any, path: string): BlackboardView {
    const view = new BlackboardView(new WorkspaceLeaf(), DEFAULT_PLUGIN_SETTINGS, undefined, undefined, store, repo);
    view.file = Object.assign(new TFile(), { path });
    return view;
  }

  beforeEach(() => { vi.clearAllMocks(); });

  it('acquires the shared document from the store on open', async () => {
    const store = new DocumentStore({ saveDelayMs: 0 });
    const repo = mkRepo(fileWith([strokeOf('a')]));
    const view = mountView(store, repo, 'D.blackboard');

    await view.onOpen();
    await tick();

    expect(repo.load).toHaveBeenCalledWith('D.blackboard');
    expect((view as any).handle).not.toBeNull();
  });

  it('skips the second clone and render when the store returns the strokes already loaded', async () => {
    let finishLoad!: (value: { file: BlackboardFile; warnings: string[]; readonly: boolean }) => void;
    const canonical = fileWith([strokeOf('a')]);
    const repo = mkRepo(canonical);
    repo.load = vi.fn().mockReturnValue(new Promise((resolve) => { finishLoad = resolve; }));
    const store = new DocumentStore({ saveDelayMs: 0 });
    const view = mountView(store, repo, 'Loaded.blackboard');

    await view.onOpen();
    const engine = (view as any).engine;
    engine.loadStrokes(canonical.strokes);
    engine.loadStrokes.mockClear();
    engine.requestRender.mockClear();
    finishLoad({ file: canonical, warnings: [], readonly: false });
    await tick();

    expect(engine.loadStrokes).not.toHaveBeenCalled();
    expect(engine.requestRender).not.toHaveBeenCalled();
    expect((view as any).handle).not.toBeNull();
    await view.onClose();
  });

  it('reloads canonical strokes when a sibling commits, WITHOUT re-centring', async () => {
    const store = new DocumentStore({ saveDelayMs: 0 });
    const repo = mkRepo(fileWith([strokeOf('a')]));
    const view = mountView(store, repo, 'D.blackboard');
    await view.onOpen();
    await tick();
    const engine = (view as any).engine;
    engine.loadStrokes.mockClear();
    engine.centerInBox.mockClear();
    engine.refitToContent.mockClear();

    // A sibling surface (embed/canvas node) commits a new stroke.
    const sibling = await store.acquire('D.blackboard', repo);
    sibling.commit(fileWith([strokeOf('a'), strokeOf('b')]));

    expect(engine.loadStrokes).toHaveBeenCalled();        // reloaded the canonical strokes
    expect(engine.centerInBox).not.toHaveBeenCalled();    // view position preserved (no jump)
    expect(engine.refitToContent).not.toHaveBeenCalled(); // no re-fit on sibling reload
  });

  // Obsidian reloads the view (setViewData) after the store's own save lands on disk. That
  // reload must not replace the engine's strokes: it wiped the undo history after every stroke,
  // and when the save was slow (iPad) it carried an older file and erased the newest stroke.
  it("ignores Obsidian's reload after its own save once the store owns the drawing", async () => {
    const store = new DocumentStore({ saveDelayMs: 0 });
    const repo = mkRepo(fileWith([strokeOf('a')]));
    const view = mountView(store, repo, 'G.blackboard');
    await view.onOpen();
    await tick();
    const engine = (view as any).engine;
    engine.loadStrokes.mockClear();

    view.setViewData('{"version":3,"strokes":[]}', false);

    expect(engine.loadStrokes).not.toHaveBeenCalled();
    expect((view as any).fileData).toBe('{"version":3,"strokes":[]}');
  });

  // Obsidian reuses one leaf's view for another drawing in the same tab. Keeping the previous
  // handle would make the new file's strokes commit into the old document (cross-file
  // overwrite). The view must release the old handle and bind to the new path.
  it('rebinds the shared document when the view is reused for another file', async () => {
    const store = new DocumentStore({ saveDelayMs: 0 });
    const repo = mkRepo(fileWith([strokeOf('a')]));
    const view = mountView(store, repo, 'A.blackboard');
    await view.onOpen();
    await tick();
    const oldHandle = (view as any).handle;

    view.file = Object.assign(new TFile(), { path: 'B.blackboard' });
    view.setViewData('{"version":3,"strokes":[]}', true);
    await tick();

    expect((view as any).attachedPath).toBe('B.blackboard');
    expect((view as any).handle.getPath()).toBe('B.blackboard');

    // A late commit from the stale handle must be inert: it cannot write into A.
    oldHandle.commit(fileWith([strokeOf('late')]));
    await store.flushAll();
    expect(repo.save.mock.calls.some((call: any[]) => call[0] === 'A.blackboard')).toBe(false);

    // The live handle writes the new document.
    (view as any).persist();
    await store.flushAll();
    expect(repo.save.mock.calls.at(-1)![0]).toBe('B.blackboard');
  });

  it('commits a finished stroke through the store so siblings refresh', async () => {
    const store = new DocumentStore({ saveDelayMs: 0 });
    const repo = mkRepo(fileWith([strokeOf('a')]));
    const view = mountView(store, repo, 'E.blackboard');
    await view.onOpen();
    await tick();
    const dc = (view as any).drawingContainer as HTMLElement;

    const sibling = await store.acquire('E.blackboard', repo);
    const onSibling = vi.fn();
    sibling.subscribe(onSibling);

    const down = new PointerEvent('pointerdown', { clientX: 5, clientY: 5, bubbles: true, cancelable: true });
    Object.defineProperty(down, 'target', { value: dc, writable: false });
    document.dispatchEvent(down);
    document.dispatchEvent(new PointerEvent('pointerup', { clientX: 5, clientY: 5, bubbles: true }));

    expect(onSibling).toHaveBeenCalled();
  });

  it('releases the shared document on close and nulls the handle', async () => {
    const store = new DocumentStore({ saveDelayMs: 0 });
    const repo = mkRepo(fileWith([strokeOf('a')]));
    const view = mountView(store, repo, 'F.blackboard');
    await view.onOpen();
    await tick();
    const handle = (view as any).handle;
    const releaseSpy = vi.spyOn(handle, 'release');

    await view.onClose();

    expect(releaseSpy).toHaveBeenCalled();
    expect((view as any).handle).toBeNull();
  });

  it('does NOT write through Obsidian on close when the store is active (single writer)', async () => {
    const store = new DocumentStore({ saveDelayMs: 0 });
    const repo = mkRepo(fileWith([strokeOf('a')]));
    const view = mountView(store, repo, 'G.blackboard');
    await view.onOpen();
    await tick();
    const modify = vi.fn().mockResolvedValue(undefined);
    (view as any).app = { vault: { modify } };

    await view.onClose();

    expect(modify).not.toHaveBeenCalled();
  });

  describe('popout document binding', () => {
    it('attaches pointer handlers to the document that owns the view', async () => {
      const dom = new JSDOM('<body></body>');
      installObsidianDom(dom.window as any);
      const view = createView();
      view.contentEl = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(view.contentEl);
      const add = vi.spyOn(dom.window.document, 'addEventListener');
      const remove = vi.spyOn(dom.window.document, 'removeEventListener');

      await view.onOpen();

      const types = add.mock.calls.map(([type]) => type);
      expect(types).toContain('pointerdown');
      expect(types).toContain('pointerup');

      await view.onClose();

      const removed = remove.mock.calls.map(([type]) => type);
      expect(removed).toContain('pointerdown');
    });
  });
});
