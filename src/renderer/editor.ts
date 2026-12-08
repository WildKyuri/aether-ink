import type { BlackboardFile, Stroke, ToolState } from '../core/entities';
import type { PageGuide } from '../core/page-guide';
import { DrawingEngine } from '../core/drawing-engine';
import { ToolManager } from '../core/tool-manager';
import { SelectionController } from '../core/selection-controller';
import { SpacePan } from '../core/space-pan';
import { ScrubbyZoom } from '../core/scrubby-zoom';
import { eraseStrokesAlongSegment } from '../core/eraser-service';

/** Screen-px margin kept around the drawing when fitting it into the pane. */
const FIT_MARGIN = 16;

export interface EditorOptions {
  onChange(file: BlackboardFile): void;
  onToolChange(state: ToolState): void;
  onSelectionChange(): void;
  undo(): void;
  redo(): void;
  convertSelection(): void;
}

/**
 * One drawing surface. Owns the engine, pointer pipeline and navigation of the standalone
 * window, adapted from Blackboard's full-page view (the embed and canvas-node paths do not
 * exist here).
 */
export class Editor {
  readonly engine: DrawingEngine;
  readonly tools: ToolManager;
  readonly selection: SelectionController;
  /** Captures every coalesced pointer sample instead of the rAF-aligned subset. */
  highFidelityInput = true;

  private readonly host: HTMLElement;
  private readonly options: EditorOptions;
  private readonly doc: Document;
  private readonly spacePan: SpacePan;
  private readonly scrubbyZoom: ScrubbyZoom;
  private readonly resizeObserver: ResizeObserver;
  private docListeners: Array<{ type: string; fn: EventListener; capture: boolean }> = [];
  private navPointers = new Map<number, { x: number; y: number }>();
  private pinchPrev: { dist: number; x: number; y: number } | null = null;
  private strokeActive = false;
  private eraseBefore: Stroke[] | null = null;
  private eraseLast: { x: number; y: number } | null = null;
  private userInteracted = false;
  private lastSize: { width: number; height: number } | null = null;
  private destroyed = false;

  constructor(host: HTMLElement, options: EditorOptions, tools = new ToolManager()) {
    this.options = options;
    this.host = host;
    this.doc = host.ownerDocument;
    this.tools = tools;
    this.engine = new DrawingEngine(host, undefined, undefined, tools);
    this.engine.setDisplaySize(host.clientWidth || 800, host.clientHeight || 600);

    this.selection = new SelectionController(this.doc, host, this.engine, {
      isActive: () => this.tools.activeTool === 'selection',
      isSurfaceActive: () => true,
      activate: () => {},
      commit: () => this.commit(),
      undo: () => options.undo(),
      redo: () => options.redo(),
      convertSelection: () => options.convertSelection(),
      selectionChanged: () => options.onSelectionChange(),
    });

    this.spacePan = new SpacePan(
      host,
      this.engine,
      () => true,
      (event) => !this.strokeActive && !this.selection.hasPointerGesture() &&
        (event.pointerType === 'mouse' ||
          (event.pointerType === 'pen' && this.tools.activeTool !== 'selection')),
      () => { this.userInteracted = true; },
    );
    this.scrubbyZoom = new ScrubbyZoom(
      this.doc,
      host,
      this.engine,
      () => true,
      () => { this.userInteracted = true; },
    );

    this.host.addEventListener('wheel', this.onWheel, { passive: false });
    this.addDocListener('pointerdown', (e) => this.onPointerDown(e as PointerEvent), true);
    this.addDocListener('pointermove', (e) => this.onPointerMove(e as PointerEvent), true);
    this.addDocListener('pointerup', (e) => this.onPointerUp(e as PointerEvent), true);
    this.addDocListener('pointercancel', (e) => this.onPointerUp(e as PointerEvent), true);

    this.resizeObserver = new ResizeObserver(() => this.layout());
    this.resizeObserver.observe(host);
  }

  /** Load a document's strokes and fit it into the pane (the reference on-screen state). */
  open(file: BlackboardFile): void {
    this.selection.clearSelection();
    this.engine.strokeManager.reset();
    this.engine.loadStrokes(file.strokes);
    this.engine.setPageGuide(file.pageGuide);
    this.userInteracted = false;
    this.lastSize = null;
    this.layout(true);
    this.engine.render();
  }

  /** Replace the strokes after an external edit, keeping the user's pan and zoom. */
  reload(file: BlackboardFile): void {
    this.engine.loadStrokes(file.strokes);
    this.engine.setPageGuide(file.pageGuide);
    this.selection.refreshAfterHistory();
    this.engine.staticDirty = true;
    this.engine.requestRender();
  }

  buildFile(): BlackboardFile {
    const contentBounds = this.engine.getContentBounds();
    const viewBounds = this.engine.getViewBounds();
    const hasContent = contentBounds.width > 0 && contentBounds.height > 0;
    return {
      version: 3,
      width: viewBounds.width > 0 ? viewBounds.width : 800,
      height: viewBounds.height > 0 ? viewBounds.height : 600,
      strokes: JSON.parse(JSON.stringify(this.engine.strokeManager.strokes)) as Stroke[],
      background: { color: 'transparent' },
      contentBounds: hasContent ? contentBounds : undefined,
      pageGuide: this.engine.getPageGuide(),
    };
  }

  setPageGuide(guide: PageGuide): void {
    this.engine.setPageGuide(guide);
    this.userInteracted = true;
    this.commit();
  }

  setTool(tool: ToolState['activeTool']): void {
    this.tools.setTool(tool);
    if (tool !== 'selection') this.selection.clearSelection();
    this.engine.requestRender();
  }

  setHighFidelityInput(enabled: boolean): void {
    this.highFidelityInput = enabled;
  }

  undo(): void {
    if (!this.engine.strokeManager.canUndo()) return;
    this.engine.strokeManager.undo();
    this.afterHistory();
  }

  redo(): void {
    if (!this.engine.strokeManager.canRedo()) return;
    this.engine.strokeManager.redo();
    this.afterHistory();
  }

  clearAll(): void {
    this.engine.strokeManager.clearAll();
    this.selection.clearSelection();
    this.afterHistory();
  }

  zoomIn(): void {
    this.userInteracted = true;
    this.engine.zoomBy(1.25);
  }

  zoomOut(): void {
    this.userInteracted = true;
    this.engine.zoomBy(0.8);
  }

  resetView(): void {
    this.userInteracted = false;
    this.engine.refitToContent(0, FIT_MARGIN, 1);
  }

  hasSelection(): boolean {
    return this.selection.hasSelection();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.resizeObserver.disconnect();
    for (const listener of this.docListeners) {
      this.doc.removeEventListener(listener.type, listener.fn, listener.capture);
    }
    this.docListeners = [];
    this.host.removeEventListener('wheel', this.onWheel);
    this.spacePan.destroy();
    this.scrubbyZoom.destroy();
    this.selection.destroy();
    this.engine.destroy();
  }

  private addDocListener(type: string, fn: EventListener, capture: boolean): void {
    this.doc.addEventListener(type, fn, capture);
    this.docListeners.push({ type, fn, capture });
  }

  private commit(): void {
    this.engine.staticDirty = true;
    this.engine.requestRender();
    this.options.onChange(this.buildFile());
  }

  private afterHistory(): void {
    this.selection.refreshAfterHistory();
    this.engine.staticDirty = true;
    this.engine.requestRender();
    this.options.onChange(this.buildFile());
  }

  /** Standalone layout: the surface fills the pane; navigation is the engine view transform. */
  private layout(force = false): void {
    const width = this.host.clientWidth;
    const height = this.host.clientHeight;
    if (this.lastSize && (width <= 0 || height <= 0)) return;
    const paneW = width || 800;
    const paneH = height || 600;
    if (!force && this.lastSize?.width === paneW && this.lastSize.height === paneH) return;
    this.lastSize = { width: paneW, height: paneH };

    if (this.userInteracted) {
      this.engine.resizeBox(paneW, paneH);
    } else {
      this.engine.setDisplaySize(paneW, paneH);
      this.engine.refitToContent(0, FIT_MARGIN, 1);
    }
  }

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    this.userInteracted = true;
    if (!(event.ctrlKey || event.metaKey)) {
      this.engine.panBy(-event.deltaX, -event.deltaY);
      return;
    }
    const rect = this.host.getBoundingClientRect();
    const cx = event.clientX - rect.left;
    const cy = event.clientY - rect.top;
    this.engine.zoomAt(Math.exp(-event.deltaY * 0.01), cx, cy);
  };

  private isInsideDrawing(event: PointerEvent): boolean {
    const target = event.target as Node | null;
    return !!target && this.host.contains(target);
  }

  private isDrawingInput(event: PointerEvent): boolean {
    return event.pointerType !== 'touch';
  }

  /**
   * Every point of a stroke. With high fidelity enabled, Chrome's coalesced samples are used,
   * so a fast stroke keeps the small geometry (numbers, symbols) that rAF alignment drops.
   */
  private handlePoint(event: PointerEvent): void {
    const coalesced = this.highFidelityInput ? event.getCoalescedEvents?.() ?? [] : [];
    // pointerdown and some devices report no coalesced samples; the event itself is the point.
    const samples = coalesced.length > 0 ? coalesced : [event];
    const tool = this.tools.activeTool;
    for (const sample of samples) {
      const [x, y] = this.engine.screenToDrawing(sample.clientX, sample.clientY, this.host);
      if (tool === 'eraser') {
        this.eraseSegment(x, y);
      } else {
        this.engine.addPoint([x, y, sample.pressure || 0.5]);
      }
    }
  }

  private onPointerDown(event: PointerEvent): void {
    if (!this.isInsideDrawing(event)) return;
    if (this.scrubbyZoom.pointerDown(event)) return;
    if (this.spacePan.pointerDown(event)) return;

    if (event.pointerType === 'touch') {
      if (this.strokeActive) return; // palm rejection
      event.preventDefault();
      this.userInteracted = true;
      this.navPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      this.pinchPrev = null;
      return;
    }

    if (this.tools.activeTool === 'selection') {
      if (this.selection.pointerDown(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }

    if (!this.isDrawingInput(event)) return;
    if (this.navPointers.size > 0) {
      if (event.pointerType !== 'pen') return;
      this.navPointers.clear();
      this.pinchPrev = null;
    }
    event.preventDefault();
    event.stopPropagation();
    this.userInteracted = true;
    this.strokeActive = true;
    if (this.tools.activeTool === 'eraser') {
      // One undo step per eraser drag: snapshot now, commit on pointerup.
      this.eraseBefore = this.engine.strokeManager.strokes.slice();
      this.eraseLast = null;
    } else {
      this.engine.beginStroke(event.pointerType);
    }
    this.handlePoint(event);
  }

  private onPointerMove(event: PointerEvent): void {
    if (this.scrubbyZoom.pointerMove(event)) return;
    if (this.spacePan.pointerMove(event)) return;
    if (this.selection.pointerMove(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (this.navPointers.has(event.pointerId)) {
      event.preventDefault();
      const previous = this.navPointers.get(event.pointerId)!;
      this.navPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (this.navPointers.size >= 2) {
        const [a, b] = [...this.navPointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const rect = this.host.getBoundingClientRect();
        const mx = (a.x + b.x) / 2 - rect.left;
        const my = (a.y + b.y) / 2 - rect.top;
        if (this.pinchPrev) {
          if (this.pinchPrev.dist > 0 && dist > 0) this.engine.zoomAt(dist / this.pinchPrev.dist, mx, my);
          const dx = mx - this.pinchPrev.x;
          const dy = my - this.pinchPrev.y;
          if (dx || dy) this.engine.panBy(dx, dy);
        }
        this.pinchPrev = { dist, x: mx, y: my };
      } else {
        const dx = event.clientX - previous.x;
        const dy = event.clientY - previous.y;
        if (dx || dy) this.engine.panBy(dx, dy);
      }
      return;
    }

    if (!this.strokeActive || !this.isDrawingInput(event)) return;
    event.preventDefault();
    event.stopPropagation();
    this.handlePoint(event);
  }

  private onPointerUp(event: PointerEvent): void {
    if (this.scrubbyZoom.pointerEnd(event)) return;
    if (this.spacePan.pointerEnd(event)) return;
    if (this.selection.pointerEnd(event)) {
      event.stopPropagation();
      return;
    }
    if (this.navPointers.has(event.pointerId)) {
      this.navPointers.delete(event.pointerId);
      this.pinchPrev = null;
      return;
    }
    if (!this.strokeActive || !this.isDrawingInput(event)) return;
    this.strokeActive = false;
    if (this.tools.activeTool !== 'eraser') {
      this.engine.endStroke();
      this.commit();
    } else {
      this.finishEraseDrag();
    }
  }

  /** Rubber-eraser sweep: remove only the part of each stroke under the segment. */
  private eraseSegment(x: number, y: number): void {
    const from = this.eraseLast ?? { x, y };
    const radius = Math.max(this.tools.activeSize, 15);
    const result = eraseStrokesAlongSegment(
      this.engine.strokeManager.strokes,
      from.x, from.y, x, y,
      radius,
    );
    this.eraseLast = { x, y };
    if (!result.changed) return;
    this.engine.strokeManager.setStrokes(result.strokes);
    this.engine.staticDirty = true;
    this.engine.requestRender();
  }

  private finishEraseDrag(): void {
    const before = this.eraseBefore;
    this.eraseBefore = null;
    this.eraseLast = null;
    if (!before) return;
    if (this.engine.strokeManager.commitReplace(before)) this.commit();
  }
}
