import type { BlackboardFile, Stroke, ToolState } from '../core/entities';
import type { PageGuide } from '../core/page-guide';
import { DrawingEngine } from '../core/drawing-engine';
import type { StrokeManager } from '../core/stroke-manager';
import type { ViewTransform } from '../core/geometry';
import { ToolManager } from '../core/tool-manager';
import { SelectionController } from '../core/selection-controller';
import { SpacePan } from '../core/space-pan';
import { ScrubbyZoom } from '../core/scrubby-zoom';
import { eraseSweep } from '../core/eraser-service';
import { hasContactPressure, isInContact, isPrimaryContact, pressureOf, strokeSamples } from '../core/pointer-samples';
import { DEFAULT_PRECISION_INK, type PrecisionInk } from '../core/precision-ink';
import { enableInputDebug, logInput, toggleInputDebug } from './input-diagnostics';

/** Screen-px margin kept around the drawing when fitting it into the pane. */
const FIT_MARGIN = 16;

export interface EditorOptions {
  canEdit?(): boolean;
  onChange(): void;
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
  writingInk: PrecisionInk | undefined = DEFAULT_PRECISION_INK;

  private readonly host: HTMLElement;
  private readonly options: EditorOptions;
  private readonly doc: Document;
  private readonly spacePan: SpacePan;
  private readonly scrubbyZoom: ScrubbyZoom;
  private readonly resizeObserver: ResizeObserver;
  private docListeners: Array<{ type: string; fn: EventListener; capture: boolean }> = [];
  private navPointers = new Map<number, { x: number; y: number }>();
  private pinchPrev: { dist: number; x: number; y: number } | null = null;
  /** Pointer that owns the active stroke; other pointers cannot extend or end it. */
  private strokePointerId: number | null = null;
  private eraseBefore: Stroke[] | null = null;
  private eraseLast: { x: number; y: number } | null = null;
  private userInteracted = false;
  private lastSize: { width: number; height: number } | null = null;
  private destroyed = false;
  private background: BlackboardFile['background'] = { color: 'transparent' };

  constructor(host: HTMLElement, options: EditorOptions, tools = new ToolManager()) {
    this.options = options;
    this.host = host;
    this.doc = host.ownerDocument;
    this.tools = tools;
    this.engine = new DrawingEngine(host, undefined, undefined, tools);
    this.engine.setDisplaySize(host.clientWidth || 800, host.clientHeight || 600);

    this.selection = new SelectionController(this.doc, host, this.engine, {
      isActive: () => this.tools.activeTool === 'selection' && !this.handActive && (options.canEdit?.() ?? true),
      isSurfaceActive: () => options.canEdit?.() ?? true,
      activate: () => { this.userInteracted = true; },
      activateForPaste: () => {
        if (this.tools.activeTool !== 'selection') this.setTool('selection');
        this.userInteracted = true;
      },
      commit: () => this.commit(),
      undo: () => options.undo(),
      redo: () => options.redo(),
      convertSelection: () => options.convertSelection(),
      selectionChanged: () => options.onSelectionChange(),
    });

    this.spacePan = new SpacePan(
      host,
      this.engine,
      () => !this.doc.querySelector('dialog[open], .doc-menu:popover-open, .aether-selection-menu'),
      () => { this.userInteracted = true; },
      (active) => {
        if (active) {
          this.selection.interrupt();
          this.scrubbyZoom.reset();
          this.finishStroke();
        }
        this.host.classList.toggle('pan-mode', active);
        this.options.onToolChange(this.tools.getState());
      },
    );
    this.scrubbyZoom = new ScrubbyZoom(
      this.doc,
      host,
      this.engine,
      () => true,
      () => { this.userInteracted = true; },
    );

    this.host.addEventListener('wheel', this.onWheel, { passive: false });
    this.host.addEventListener('lostpointercapture', this.onLostCapture);
    this.doc.defaultView?.addEventListener('blur', this.interruptInput);
    this.addDocListener('pointerdown', (e) => this.onPointerDown(e as PointerEvent), true);
    this.addDocListener('pointermove', (e) => this.onPointerMove(e as PointerEvent), true);
    this.addDocListener('pointerup', (e) => this.onPointerUp(e as PointerEvent), true);
    this.addDocListener('pointercancel', (e) => this.onPointerUp(e as PointerEvent), true);
    this.addDocListener('visibilitychange', this.onVisibility, false);
    this.addDocListener('keydown', (e) => this.onKeyDown(e as KeyboardEvent), true);

    this.resizeObserver = new ResizeObserver(() => this.layout());
    this.resizeObserver.observe(host);

    const query = this.doc.defaultView?.location.search ?? '';
    if (new URLSearchParams(query).get('inputDebug') === '1') enableInputDebug(host);
  }

  /** Load a document's strokes and fit it into the pane (the reference on-screen state). */
  open(file: BlackboardFile, history?: StrokeManager, view?: ViewTransform): void {
    this.endGestures(true);
    this.background = file.background;
    this.engine.loadStrokes(file.strokes, history);
    this.engine.setPageGuide(file.pageGuide);
    this.userInteracted = false;
    this.lastSize = null;
    this.layout(true);
    if (view) {
      this.userInteracted = true;
      this.engine.setView(view);
    }
    this.engine.render();
  }

  /** Replace the strokes after an external edit, keeping the user's pan and zoom. */
  reload(file: BlackboardFile): void {
    this.selection.interrupt();
    this.finishStroke(true);
    this.engine.loadStrokes(file.strokes);
    this.background = file.background;
    this.engine.setPageGuide(file.pageGuide);
    this.selection.refreshAfterHistory();
  }

  buildFile(): BlackboardFile {
    // A debounce from the previous edit may expire while the next gesture is still live.
    const strokes = this.eraseBefore ?? this.engine.strokeManager.strokes;
    const contentBounds = this.engine.getContentBounds(strokes);
    const viewBounds = this.engine.getViewBounds(contentBounds);
    const hasContent = contentBounds.width > 0 && contentBounds.height > 0;
    return {
      version: 3,
      width: viewBounds.width > 0 ? viewBounds.width : 800,
      height: viewBounds.height > 0 ? viewBounds.height : 600,
      strokes: strokes.slice(),
      background: this.background,
      contentBounds: hasContent ? contentBounds : undefined,
      pageGuide: this.engine.getPageGuide(),
    };
  }

  setPageGuide(guide: PageGuide): void {
    if (this.options.canEdit?.() === false) return;
    this.engine.setPageGuide(guide);
    this.userInteracted = true;
    this.commit();
  }

  setTool(tool: ToolState['activeTool']): void {
    if (tool !== this.tools.activeTool) this.finishStroke();
    if (this.panMode) this.setPanMode(false);
    this.tools.setTool(tool);
    if (tool !== 'selection') this.selection.clearSelection();
    this.engine.requestRender();
    this.options.onToolChange(this.tools.getState());
  }

  get panMode(): boolean {
    return this.spacePan.enabled;
  }

  get handActive(): boolean {
    return this.spacePan.active;
  }

  setPanMode(enabled: boolean): void {
    this.spacePan.setEnabled(enabled);
  }

  setHighFidelityInput(enabled: boolean): void {
    this.highFidelityInput = enabled;
  }

  undo(): void {
    if (this.options.canEdit?.() === false) return;
    this.selection.interrupt();
    this.finishStroke(true);
    if (!this.engine.strokeManager.canUndo()) return;
    this.engine.strokeManager.undo();
    this.afterHistory();
  }

  redo(): void {
    if (this.options.canEdit?.() === false) return;
    this.selection.interrupt();
    this.finishStroke(true);
    if (!this.engine.strokeManager.canRedo()) return;
    this.engine.strokeManager.redo();
    this.afterHistory();
  }

  clearAll(): void {
    if (this.options.canEdit?.() === false) return;
    this.endGestures(true);
    this.engine.strokeManager.clearAll();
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
    this.host.removeEventListener('lostpointercapture', this.onLostCapture);
    this.doc.defaultView?.removeEventListener('blur', this.interruptInput);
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
    this.options.onChange();
  }

  private afterHistory(): void {
    this.selection.refreshAfterHistory();
    this.engine.staticDirty = true;
    this.engine.requestRender();
    this.commit();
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
    const target = event.target as Element | null;
    if (target && this.host.contains(target)) return true;
    // If the target is generic, hit-test the position without drawing through UI or a read-only surface.
    return (target === this.doc.body || target === this.doc.documentElement || target === null) &&
      this.host.contains(this.doc.elementFromPoint(event.clientX, event.clientY));
  }

  /**
   * Every point of a stroke. With high fidelity enabled, Chrome's coalesced samples are used,
   * so a fast stroke keeps the small geometry (numbers, symbols) that rAF alignment drops.
   */
  private handlePoint(event: PointerEvent): void {
    const samples = strokeSamples(event, this.highFidelityInput);
    if (samples.length === 0) {
      logInput('muestra descartada: sin contacto');
      return;
    }
    const tool = this.tools.activeTool;
    const precision = this.engine.precisionStroke;
    const rect = this.host.getBoundingClientRect();
    for (const sample of samples) {
      const [x, y] = this.engine.screenToDrawing(sample.clientX, sample.clientY, this.host, rect);
      if (tool === 'eraser') {
        this.eraseSegment(x, y);
      } else if (!this.engine.strokeInProgress) {
        logInput('punto descartado por el motor: no hay trazo activo');
      } else {
        const reported = precision && hasContactPressure(sample);
        this.engine.addPoint([x, y, reported ? sample.pressure : pressureOf(sample)], reported);
      }
    }
  }

  private onPointerDown(event: PointerEvent): void {
    if (!this.isInsideDrawing(event)) {
      logInput(`down ${event.pointerType} descartado: fuera de la superficie`);
      return;
    }
    if (this.strokePointerId !== null) {
      logInput(`down ignorado: el trazo es de #${this.strokePointerId}`);
      return;
    }
    if (isPrimaryContact(event)) this.host.focus({ preventScroll: true });
    if (this.spacePan.pointerDown(event) || (!this.handActive && this.scrubbyZoom.pointerDown(event))) {
      logInput('down consumido: navegación');
      return;
    }

    if (event.pointerType === 'touch') {
      logInput('down consumido: navegación táctil');
      event.preventDefault();
      this.userInteracted = true;
      this.navPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      this.pinchPrev = null;
      return;
    }

    if (this.handActive) return;

    if (this.tools.activeTool === 'selection') {
      if (this.selection.pointerDown(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
      logInput('down procesado por la herramienta Selección');
      return;
    }

    if (event.button !== 0 && !(event.pointerType === 'pen' && event.button === -1)) {
      logInput(`down descartado: botón ${event.button}`);
      return;
    }
    if (!isInContact(event)) {
      logInput('down descartado: sin contacto');
      return;
    }
    if (this.navPointers.size > 0) {
      if (event.pointerType !== 'pen') {
        logInput('down descartado: navegación táctil en curso');
        return;
      }
      this.navPointers.clear();
      this.pinchPrev = null;
    }
    event.preventDefault();
    event.stopPropagation();
    this.userInteracted = true;
    this.strokePointerId = event.pointerId;
    this.captureStrokePointer(event.pointerId);
    logInput(`down aceptado ${event.pointerType} #${event.pointerId} (${this.tools.activeTool}) ` +
      `cap=${this.host.hasPointerCapture?.(event.pointerId) ? 'Y' : 'N'}`);
    if (this.tools.activeTool === 'eraser') {
      // One undo step per eraser drag: snapshot now, commit on pointerup.
      this.eraseBefore = this.engine.strokeManager.strokes.slice();
      this.eraseLast = null;
    } else {
      this.engine.beginStroke(this.tools.activeTool === 'pen' ? this.writingInk : undefined);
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

    if (this.strokePointerId === null) return; // hover: no stroke to extend
    if (event.pointerId !== this.strokePointerId) {
      logInput(`move #${event.pointerId} ignorado: el trazo es de #${this.strokePointerId}`);
      return;
    }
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
    if (this.strokePointerId === null) return;
    if (event.pointerId !== this.strokePointerId) {
      logInput(`up #${event.pointerId} ignorado: el trazo es de #${this.strokePointerId}`);
      return;
    }
    if (event.type === 'pointerup' && (this.eraseBefore || this.engine.precisionStroke)) {
      const [x, y] = this.engine.screenToDrawing(event.clientX, event.clientY, this.host);
      if (this.eraseBefore) this.eraseSegment(x, y);
      else this.engine.addReleasePoint(x, y);
    }
    this.finishStroke();
  }

  /** Close the active stroke, release capture and report why it produced nothing, if it did. */
  private finishStroke(cancel = false): void {
    const pointerId = this.strokePointerId;
    if (pointerId === null) return;
    this.strokePointerId = null;
    this.releaseStrokePointer(pointerId);
    if (this.eraseBefore) {
      this.finishEraseDrag(cancel);
    } else if (cancel) {
      this.engine.cancelStroke();
    } else if (this.engine.endStroke()) {
      logInput('trazo confirmado');
      this.commit();
    } else {
      logInput('trazo vacío: el motor no recibió puntos');
    }
  }

  /** Capture keeps move/up coming when the pen leaves the canvas; document listeners are backup. */
  private captureStrokePointer(pointerId: number): void {
    try {
      this.host.setPointerCapture(pointerId);
    } catch {
      // Without capture the document-level listeners still see the gesture.
    }
  }

  private releaseStrokePointer(pointerId: number): void {
    if (!this.host.hasPointerCapture?.(pointerId)) return;
    try {
      this.host.releasePointerCapture(pointerId);
    } catch {
      // Capture already gone (pointercancel or window switch).
    }
  }

  private readonly onLostCapture = (event: PointerEvent): void => {
    if (event.pointerId !== this.strokePointerId) return;
    logInput('captura perdida: se cierra el trazo');
    this.finishStroke();
  };

  private readonly onVisibility = (): void => {
    if (this.doc.hidden) this.interruptInput();
  };

  readonly interruptInput = (): void => {
    this.endGestures(false);
  };

  private endGestures(cancel: boolean): void {
    this.spacePan.reset();
    this.scrubbyZoom.reset();
    this.navPointers.clear();
    this.pinchPrev = null;
    if (cancel) this.selection.clearSelection();
    else this.selection.interrupt();
    this.finishStroke(cancel);
  }

  private onKeyDown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (event.defaultPrevented || this.doc.querySelector('dialog[open]') || target?.isContentEditable ||
        target?.closest?.('input, textarea, select, [contenteditable]')) return;
    if (event.key === 'Escape') {
      this.endGestures(true);
      return;
    }
    if (event.repeat || !event.ctrlKey || !event.shiftKey || event.code !== 'KeyD') return;
    event.preventDefault();
    toggleInputDebug(this.host);
  }

  /** Rubber-eraser sweep: remove only the part of each stroke under the segment. */
  private eraseSegment(x: number, y: number): void {
    if (this.eraseLast?.x === x && this.eraseLast.y === y) return;
    const from = this.eraseLast ?? { x, y };
    const radius = Math.max(this.tools.activeSize, 15);
    const replacements = eraseSweep(this.engine.strokeManager, from.x, from.y, x, y, radius);
    this.eraseLast = { x, y };
    for (const [stroke, fragments] of replacements) {
      this.engine.invalidateStroke(stroke);
      for (const fragment of fragments) this.engine.invalidateStroke(fragment);
    }
  }

  private finishEraseDrag(cancel: boolean): void {
    const before = this.eraseBefore;
    this.eraseBefore = null;
    this.eraseLast = null;
    if (!before) return;
    if (cancel) {
      this.engine.strokeManager.setStrokes(before);
      this.engine.staticDirty = true;
      this.engine.requestRender();
    } else if (this.engine.strokeManager.commitReplace(before)) this.commit();
  }
}
