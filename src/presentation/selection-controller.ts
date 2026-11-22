import type { Stroke } from '../domain/entities';
import type { Bounds } from '../domain/geometry';
import {
  boundsForStrokeIds,
  cloneStrokes,
  cornerAtPoint,
  moveSelected,
  normalizedBounds,
  oppositeCorner,
  pointInBounds,
  scaleSelected,
  strokeIdsInBounds,
  type SelectionCorner,
} from '../domain/selection-geometry';
import type { DrawingEngine } from '../infrastructure/canvas-renderer';

type Point2 = { x: number; y: number };

type Gesture =
  | {
      kind: 'marquee';
      pointerId: number;
      start: Point2;
      current: Point2;
      additive: boolean;
    }
  | {
      kind: 'move';
      pointerId: number;
      start: Point2;
      before: Stroke[];
      original: Stroke[];
      changed: boolean;
    }
  | {
      kind: 'scale';
      pointerId: number;
      start: Point2;
      anchor: Point2;
      corner: SelectionCorner;
      before: Stroke[];
      original: Stroke[];
      changed: boolean;
    };

export interface SelectionControllerOptions {
  isActive(): boolean;
  activate(): void;
  commit(): void;
}

/**
 * Vector selection for one drawing surface. Pointer coordinates are converted through the
 * engine before hit-testing, so marquee, movement and scaling operate entirely in drawing
 * space and remain correct under pan, zoom and Obsidian Canvas CSS transforms.
 */
export class SelectionController {
  private selected = new Set<string>();
  private gesture: Gesture | null = null;
  private readonly onKeyDown = (event: KeyboardEvent) => this.keyDown(event);

  constructor(
    private doc: Document,
    private container: HTMLElement,
    private engine: DrawingEngine,
    private options: SelectionControllerOptions,
  ) {
    doc.addEventListener('keydown', this.onKeyDown, true);
  }

  getSelectedIds(): ReadonlySet<string> {
    return new Set(this.selected);
  }

  pointerDown(event: PointerEvent): boolean {
    if (!this.options.isActive() || (event.pointerType !== 'pen' && event.pointerType !== 'mouse')) {
      return false;
    }
    if (event.button !== 0 && event.pointerType === 'mouse') return false;
    this.options.activate();
    const point = this.point(event);
    const bounds = this.bounds();
    const tolerance = 10 / this.engine.getViewTransform().scale;
    const corner = bounds ? cornerAtPoint(point.x, point.y, bounds, tolerance) : null;
    if (bounds && corner) {
      this.gesture = {
        kind: 'scale',
        pointerId: event.pointerId,
        start: point,
        anchor: oppositeCorner(bounds, corner),
        corner,
        before: cloneStrokes(this.engine.strokeManager.strokes),
        original: cloneStrokes(this.engine.strokeManager.strokes),
        changed: false,
      };
    } else if (bounds && pointInBounds(point.x, point.y, bounds)) {
      this.gesture = {
        kind: 'move',
        pointerId: event.pointerId,
        start: point,
        before: cloneStrokes(this.engine.strokeManager.strokes),
        original: cloneStrokes(this.engine.strokeManager.strokes),
        changed: false,
      };
    } else {
      if (!event.shiftKey) this.selected.clear();
      this.gesture = {
        kind: 'marquee',
        pointerId: event.pointerId,
        start: point,
        current: point,
        additive: event.shiftKey,
      };
    }
    this.refreshOverlay();
    return true;
  }

  pointerMove(event: PointerEvent): boolean {
    const gesture = this.gesture;
    if (!gesture || gesture.pointerId !== event.pointerId) return false;
    const point = this.point(event);
    if (gesture.kind === 'marquee') {
      gesture.current = point;
    } else if (gesture.kind === 'move') {
      const dx = point.x - gesture.start.x;
      const dy = point.y - gesture.start.y;
      gesture.changed = gesture.changed || Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9;
      this.engine.strokeManager.setStrokes(moveSelected(gesture.original, this.selected, dx, dy));
      this.repaint();
    } else {
      const startDistance = Math.hypot(
        gesture.start.x - gesture.anchor.x,
        gesture.start.y - gesture.anchor.y,
      );
      const currentDistance = Math.hypot(point.x - gesture.anchor.x, point.y - gesture.anchor.y);
      if (startDistance > 1e-9 && Number.isFinite(currentDistance)) {
        const scale = Math.min(100, Math.max(0.01, currentDistance / startDistance));
        gesture.changed = gesture.changed || Math.abs(scale - 1) > 1e-9;
        this.engine.strokeManager.setStrokes(
          scaleSelected(gesture.original, this.selected, gesture.anchor, scale),
        );
        this.repaint();
      }
    }
    this.refreshOverlay();
    return true;
  }

  pointerEnd(event: PointerEvent): boolean {
    const gesture = this.gesture;
    if (!gesture || gesture.pointerId !== event.pointerId) return false;
    if (gesture.kind === 'marquee') {
      const area = normalizedBounds(
        gesture.start.x,
        gesture.start.y,
        gesture.current.x,
        gesture.current.y,
      );
      const found = strokeIdsInBounds(this.engine.strokeManager.strokes, area);
      if (!gesture.additive) this.selected.clear();
      for (const id of found) this.selected.add(id);
    } else if (gesture.changed && this.engine.strokeManager.commitReplace(gesture.before)) {
      this.options.commit();
    }
    this.gesture = null;
    this.refreshOverlay();
    return true;
  }

  cancel(): void {
    const gesture = this.gesture;
    if (gesture && gesture.kind !== 'marquee') {
      this.engine.strokeManager.setStrokes(cloneStrokes(gesture.before));
      this.repaint();
    }
    this.gesture = null;
    this.selected.clear();
    this.refreshOverlay();
  }

  clearSelection(): void {
    this.gesture = null;
    this.selected.clear();
    this.refreshOverlay();
  }

  refreshAfterHistory(): void {
    const existing = new Set(this.engine.strokeManager.strokes.map((stroke) => stroke.id));
    for (const id of this.selected) {
      if (!existing.has(id)) this.selected.delete(id);
    }
    this.refreshOverlay();
  }

  destroy(): void {
    this.doc.removeEventListener('keydown', this.onKeyDown, true);
    this.engine.setSelectionOverlay?.(null);
    this.gesture = null;
    this.selected.clear();
  }

  private keyDown(event: KeyboardEvent): void {
    if (!this.options.isActive() || this.isTextInput(event.target)) return;
    if (event.key === 'Escape') {
      if (this.gesture || this.selected.size > 0) {
        event.preventDefault();
        event.stopPropagation();
        this.cancel();
      }
      return;
    }
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    if (this.selected.size === 0 || this.gesture) return;
    event.preventDefault();
    event.stopPropagation();
    const before = cloneStrokes(this.engine.strokeManager.strokes);
    this.engine.strokeManager.setStrokes(
      this.engine.strokeManager.strokes.filter((stroke) => !this.selected.has(stroke.id)),
    );
    if (this.engine.strokeManager.commitReplace(before)) this.options.commit();
    this.selected.clear();
    this.repaint();
    this.refreshOverlay();
  }

  private point(event: PointerEvent): Point2 {
    const [x, y] = this.engine.screenToDrawing(event.clientX, event.clientY, this.container);
    return { x, y };
  }

  private bounds(): Bounds | null {
    return boundsForStrokeIds(this.engine.strokeManager.strokes, this.selected);
  }

  private refreshOverlay(): void {
    const marquee = this.gesture?.kind === 'marquee'
      ? normalizedBounds(
          this.gesture.start.x,
          this.gesture.start.y,
          this.gesture.current.x,
          this.gesture.current.y,
        )
      : null;
    this.engine.setSelectionOverlay?.(this.bounds(), marquee);
  }

  private repaint(): void {
    this.engine.staticDirty = true;
    this.engine.requestRender();
  }

  private isTextInput(target: EventTarget | null): boolean {
    const element = target as HTMLElement | null;
    return !!element && (
      element.isContentEditable ||
      !!element.closest?.('input, textarea, select, [contenteditable="true"]')
    );
  }
}
