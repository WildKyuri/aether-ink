import type { Stroke } from './entities';
import type { Bounds, ViewTransform } from './geometry';
import {
  boundsForStrokeIds,
  cloneStrokes,
  cornerAtPoint,
  expandGroupedStrokeIds,
  moveSelected,
  normalizedBounds,
  oppositeCorner,
  pointInBounds,
  scaleSelected,
  strokeIdsInBounds,
} from './selection-geometry';
import type { DrawingEngine } from './drawing-engine';
import { sharedVectorClipboard, type VectorClipboard } from './vector-clipboard';
import { performanceDiagnostics } from './performance-diagnostics';
import { isPrimaryContact } from './pointer-samples';

type Point2 = { x: number; y: number };
let liveSelectionControllers = 0;

interface TransformGesture {
  pointerId: number;
  start: Point2;
  bounds: Bounds;
  preview: ViewTransform | null;
}

type Gesture =
  | {
      kind: 'marquee';
      pointerId: number;
      start: Point2;
      current: Point2;
      additive: boolean;
    }
  | (TransformGesture & { kind: 'move' })
  | (TransformGesture & { kind: 'scale'; anchor: Point2 });

export interface SelectionControllerOptions {
  isActive(): boolean;
  isSurfaceActive?(): boolean;
  activate(): void;
  commit(): void;
  undo?(): void;
  redo?(): void;
  convertSelection?(): void;
  selectionChanged?(): void;
}

/**
 * Vector selection for one drawing surface. Pointer coordinates are converted through the
 * engine before hit-testing, so marquee, movement and scaling operate entirely in drawing
 * space and remain correct under pan, zoom and Obsidian Canvas CSS transforms.
 */
export class SelectionController {
  private selected = new Set<string>();
  private gesture: Gesture | null = null;
  private contextMenu: HTMLElement | null = null;
  private destroyed = false;
  private readonly onKeyDown = (event: KeyboardEvent) => this.keyDown(event);
  private readonly onContextMenu = (event: MouseEvent) => this.showContextMenu(event);
  private readonly onLostCapture = (event: PointerEvent) => {
    if (this.gesture?.pointerId === event.pointerId) this.interrupt();
  };
  private readonly onDocumentPointerDown = (event: PointerEvent) => {
    if (this.contextMenu && !this.contextMenu.contains(event.target as Node | null)) {
      this.closeContextMenu();
    }
  };

  constructor(
    private doc: Document,
    private container: HTMLElement,
    private engine: DrawingEngine,
    private options: SelectionControllerOptions,
    private clipboard: VectorClipboard = sharedVectorClipboard,
  ) {
    doc.addEventListener('keydown', this.onKeyDown, true);
    container.addEventListener('contextmenu', this.onContextMenu);
    container.addEventListener('lostpointercapture', this.onLostCapture);
    doc.addEventListener('pointerdown', this.onDocumentPointerDown, true);
    liveSelectionControllers++;
    performanceDiagnostics.gauge('listeners.selectionControllers', liveSelectionControllers);
  }

  getSelectedIds(): ReadonlySet<string> {
    return new Set(this.selected);
  }

  hasSelection(): boolean {
    return this.selected.size > 0;
  }

  /** Detached vector snapshot. Group expansion happens before cloning. */
  snapshotSelectedStrokes(): Stroke[] {
    return this.selectedStrokes();
  }

  pointerDown(event: PointerEvent): boolean {
    if (!this.options.isActive() || this.gesture || !isPrimaryContact(event)) return false;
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
        bounds,
        preview: null,
      };
    } else if (bounds && pointInBounds(point.x, point.y, bounds)) {
      this.gesture = {
        kind: 'move',
        pointerId: event.pointerId,
        start: point,
        bounds,
        preview: null,
      };
    } else {
      this.gesture = {
        kind: 'marquee',
        pointerId: event.pointerId,
        start: point,
        current: point,
        additive: event.shiftKey,
      };
    }
    try {
      this.container.setPointerCapture(event.pointerId);
    } catch {
      // Document listeners remain available when the pointer cannot be captured.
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
      if (Number.isFinite(dx) && Number.isFinite(dy)) {
        gesture.preview = { scale: 1, offsetX: dx, offsetY: dy };
      }
    } else {
      const startDistance = Math.hypot(
        gesture.start.x - gesture.anchor.x,
        gesture.start.y - gesture.anchor.y,
      );
      const currentDistance = Math.hypot(point.x - gesture.anchor.x, point.y - gesture.anchor.y);
      if (startDistance > 1e-9 && Number.isFinite(currentDistance)) {
        const scale = Math.min(100, Math.max(0.01, currentDistance / startDistance));
        gesture.preview = {
          scale,
          offsetX: gesture.anchor.x * (1 - scale),
          offsetY: gesture.anchor.y * (1 - scale),
        };
      }
    }
    if (gesture.kind !== 'marquee' && gesture.preview) {
      this.engine.setSelectionTransform({ ids: this.selected, view: gesture.preview });
    }
    this.refreshOverlay();
    return true;
  }

  pointerEnd(event: PointerEvent): boolean {
    const gesture = this.gesture;
    if (!gesture || gesture.pointerId !== event.pointerId) return false;
    if (event.type === 'pointercancel') {
      this.interrupt();
      return true;
    }
    if (gesture.kind === 'marquee') {
      const area = normalizedBounds(
        gesture.start.x,
        gesture.start.y,
        gesture.current.x,
        gesture.current.y,
      );
      const found = expandGroupedStrokeIds(
        this.engine.strokeManager.strokes,
        strokeIdsInBounds(this.engine.strokeManager.strokes, area),
      );
      if (!gesture.additive) this.selected.clear();
      for (const id of found) this.selected.add(id);
      this.selected = expandGroupedStrokeIds(this.engine.strokeManager.strokes, this.selected);
    } else if (gesture.preview) {
      const { scale, offsetX, offsetY } = gesture.preview;
      const before = this.engine.strokeManager.strokes;
      if (Math.abs(scale - 1) > 1e-9 || Math.abs(offsetX) > 1e-9 || Math.abs(offsetY) > 1e-9) {
        this.engine.strokeManager.setStrokes(gesture.kind === 'move'
          ? moveSelected(before, this.selected, offsetX, offsetY)
          : scaleSelected(before, this.selected, gesture.anchor, scale));
        if (this.engine.strokeManager.commitReplace(before)) this.options.commit();
      }
    }
    this.releaseGesture();
    this.refreshOverlay();
    this.options.selectionChanged?.();
    return true;
  }

  get isDragging(): boolean {
    return this.gesture !== null;
  }

  interrupt(): void {
    this.closeContextMenu();
    if (!this.gesture) return;
    this.releaseGesture();
    this.refreshOverlay();
  }

  private releaseGesture(): void {
    const gesture = this.gesture;
    this.gesture = null;
    if (gesture && gesture.kind !== 'marquee' && gesture.preview) {
      this.engine.setSelectionTransform(null);
    }
    if (gesture && this.container.hasPointerCapture(gesture.pointerId)) {
      this.container.releasePointerCapture(gesture.pointerId);
    }
  }

  clearSelection(): void {
    this.interrupt();
    this.selected.clear();
    this.refreshOverlay();
    this.options.selectionChanged?.();
  }

  refreshAfterHistory(): void {
    const existing = new Set(this.engine.strokeManager.strokes.map((stroke) => stroke.id));
    for (const id of this.selected) {
      if (!existing.has(id)) this.selected.delete(id);
    }
    this.selected = expandGroupedStrokeIds(this.engine.strokeManager.strokes, this.selected);
    this.refreshOverlay();
    this.options.selectionChanged?.();
  }

  copySelected(): boolean {
    const strokes = this.selectedStrokes();
    return this.clipboard.copy(strokes);
  }

  cutSelected(): boolean {
    if (!this.copySelected()) return false;
    return this.deleteSelected();
  }

  paste(): boolean {
    const pasted = this.clipboard.paste();
    if (pasted.length === 0) return false;
    if (this.gesture) this.interrupt();
    const before = this.engine.strokeManager.strokes;
    this.engine.strokeManager.setStrokes([...this.engine.strokeManager.strokes, ...pasted]);
    return this.commitReplacement(before, new Set(pasted.map((stroke) => stroke.id)));
  }

  duplicateSelected(): boolean {
    const duplicates = this.clipboard.duplicate(this.selectedStrokes());
    if (duplicates.length === 0) return false;
    if (this.gesture) this.interrupt();
    const before = this.engine.strokeManager.strokes;
    this.engine.strokeManager.setStrokes([...this.engine.strokeManager.strokes, ...duplicates]);
    return this.commitReplacement(before, new Set(duplicates.map((stroke) => stroke.id)));
  }

  groupSelected(): boolean {
    this.selected = expandGroupedStrokeIds(this.engine.strokeManager.strokes, this.selected);
    if (this.selected.size < 2) return false;
    const before = this.engine.strokeManager.strokes;
    const groupId = crypto.randomUUID();
    this.engine.strokeManager.setStrokes(this.engine.strokeManager.strokes.map((stroke) =>
      this.selected.has(stroke.id) ? { ...stroke, groupId } : stroke));
    return this.commitReplacement(before, new Set(this.selected));
  }

  canGroupSelected(): boolean {
    return expandGroupedStrokeIds(this.engine.strokeManager.strokes, this.selected).size > 1;
  }

  ungroupSelected(): boolean {
    this.selected = expandGroupedStrokeIds(this.engine.strokeManager.strokes, this.selected);
    if (!this.engine.strokeManager.strokes.some((stroke) =>
      this.selected.has(stroke.id) && !!stroke.groupId)) return false;
    const before = this.engine.strokeManager.strokes;
    this.engine.strokeManager.setStrokes(this.engine.strokeManager.strokes.map((stroke) => {
      if (!this.selected.has(stroke.id) || !stroke.groupId) return stroke;
      const ungrouped = { ...stroke };
      delete ungrouped.groupId;
      return ungrouped;
    }));
    return this.commitReplacement(before, new Set(this.selected));
  }

  canUngroupSelected(): boolean {
    const selected = expandGroupedStrokeIds(this.engine.strokeManager.strokes, this.selected);
    return this.engine.strokeManager.strokes.some((stroke) =>
      selected.has(stroke.id) && !!stroke.groupId);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.doc.removeEventListener('keydown', this.onKeyDown, true);
    this.container.removeEventListener('contextmenu', this.onContextMenu);
    this.container.removeEventListener('lostpointercapture', this.onLostCapture);
    this.doc.removeEventListener('pointerdown', this.onDocumentPointerDown, true);
    this.interrupt();
    this.engine.setSelectionOverlay?.(null);
    this.selected.clear();
    liveSelectionControllers--;
    performanceDiagnostics.gauge('listeners.selectionControllers', liveSelectionControllers);
  }

  private keyDown(event: KeyboardEvent): void {
    if (this.isTextInput(event.target)) return;
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      this.options.isSurfaceActive?.()
    ) {
      const history = event.code === 'KeyZ' && this.options.undo
        ? () => this.options.undo?.()
        : event.code === 'KeyY' && this.options.redo
          ? () => this.options.redo?.()
          : null;
      if (history) {
        event.preventDefault();
        event.stopImmediatePropagation();
        history();
        return;
      }
    }
    if (!this.options.isActive()) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const operation = event.code === 'KeyC' && !event.shiftKey
        ? () => this.copySelected()
        : event.code === 'KeyX' && !event.shiftKey
          ? () => this.cutSelected()
          : event.code === 'KeyV' && !event.shiftKey
            ? () => this.paste()
            : event.code === 'KeyD' && !event.shiftKey
              ? () => this.duplicateSelected()
              : null;
      if (operation) {
        event.preventDefault();
        event.stopImmediatePropagation();
        operation();
        return;
      }
    }
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    if (this.selected.size === 0 || this.gesture) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.deleteSelected();
  }

  private deleteSelected(): boolean {
    this.selected = expandGroupedStrokeIds(this.engine.strokeManager.strokes, this.selected);
    if (this.selected.size === 0 || this.gesture) return false;
    const before = this.engine.strokeManager.strokes;
    this.engine.strokeManager.setStrokes(
      this.engine.strokeManager.strokes.filter((stroke) => !this.selected.has(stroke.id)),
    );
    return this.commitReplacement(before, new Set());
  }

  private selectedStrokes(): Stroke[] {
    this.selected = expandGroupedStrokeIds(this.engine.strokeManager.strokes, this.selected);
    return cloneStrokes(
      this.engine.strokeManager.strokes.filter((stroke) => this.selected.has(stroke.id)),
    );
  }

  private commitReplacement(before: Stroke[], selected: Set<string>): boolean {
    if (!this.engine.strokeManager.commitReplace(before)) return false;
    this.selected = expandGroupedStrokeIds(this.engine.strokeManager.strokes, selected);
    this.options.commit();
    this.repaint();
    this.refreshOverlay();
    this.options.selectionChanged?.();
    return true;
  }

  private showContextMenu(event: MouseEvent): void {
    if (!this.options.isActive() || this.selected.size === 0) return;
    const target = event.target as Node | null;
    if (!target || !this.container.contains(target)) return;
    event.preventDefault();
    event.stopPropagation();
    this.options.activate();
    this.closeContextMenu();
    const menu = this.doc.createElement('div');
    menu.className = 'aether-selection-menu';
    menu.setAttribute('role', 'menu');
    menu.style.left = `${event.clientX}px`;
    menu.style.top = `${event.clientY}px`;
    const commands: Array<{
      label: string;
      shortcut?: string;
      enabled: boolean;
      run: () => boolean;
    }> = [
      { label: 'Copiar', shortcut: 'Ctrl+C', enabled: true, run: () => this.copySelected() },
      { label: 'Cortar', shortcut: 'Ctrl+X', enabled: true, run: () => this.cutSelected() },
      { label: 'Pegar', shortcut: 'Ctrl+V', enabled: this.clipboard.hasContent(), run: () => this.paste() },
      { label: 'Duplicar', shortcut: 'Ctrl+D', enabled: true, run: () => this.duplicateSelected() },
      {
        label: 'Agrupar',
        enabled: this.canGroupSelected(),
        run: () => this.groupSelected(),
      },
      {
        label: 'Desagrupar',
        enabled: this.canUngroupSelected(),
        run: () => this.ungroupSelected(),
      },
      {
        label: 'Convertir selección a Markdown',
        enabled: !!this.options.convertSelection,
        run: () => {
          this.options.convertSelection?.();
          return true;
        },
      },
    ];
    for (const command of commands) {
      const button = this.doc.createElement('button');
      button.type = 'button';
      button.disabled = !command.enabled;
      button.setAttribute('role', 'menuitem');
      const label = this.doc.createElement('span');
      label.textContent = command.label;
      button.appendChild(label);
      if (command.shortcut) {
        const shortcut = this.doc.createElement('kbd');
        shortcut.textContent = command.shortcut;
        button.appendChild(shortcut);
      }
      button.addEventListener('click', () => {
        command.run();
        this.closeContextMenu();
      });
      menu.appendChild(button);
    }
    this.doc.body.appendChild(menu);
    this.contextMenu = menu;
  }

  private closeContextMenu(): void {
    this.contextMenu?.remove();
    this.contextMenu = null;
  }

  private point(event: PointerEvent): Point2 {
    const [x, y] = this.engine.screenToDrawing(event.clientX, event.clientY, this.container);
    return { x, y };
  }

  private bounds(): Bounds | null {
    return boundsForStrokeIds(this.engine.strokeManager.strokes, this.selected);
  }

  private refreshOverlay(): void {
    const gesture = this.gesture;
    const marquee = gesture?.kind === 'marquee'
      ? normalizedBounds(
          gesture.start.x,
          gesture.start.y,
          gesture.current.x,
          gesture.current.y,
        )
      : null;
    let bounds = gesture && gesture.kind !== 'marquee' ? gesture.bounds : this.bounds();
    if (bounds && gesture && gesture.kind !== 'marquee' && gesture.preview) {
      const { scale, offsetX, offsetY } = gesture.preview;
      bounds = {
        x: bounds.x * scale + offsetX,
        y: bounds.y * scale + offsetY,
        width: bounds.width * scale,
        height: bounds.height * scale,
      };
    }
    this.engine.setSelectionOverlay(bounds, marquee);
  }

  private repaint(): void {
    this.engine.staticDirty = true;
    this.engine.requestRender();
  }

  private isTextInput(target: EventTarget | null): boolean {
    const element = target as HTMLElement | null;
    return !!element && (
      element.isContentEditable ||
      !!element.closest?.('dialog, input, textarea, select, [contenteditable="true"]')
    );
  }
}
