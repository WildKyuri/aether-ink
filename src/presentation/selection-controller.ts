import type { Stroke } from '../domain/entities';
import type { Bounds } from '../domain/geometry';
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
  type SelectionCorner,
} from '../domain/selection-geometry';
import type { DrawingEngine } from '../infrastructure/canvas-renderer';
import { sharedVectorClipboard, type VectorClipboard } from '../application/vector-clipboard';
import { performanceDiagnostics } from '../application/performance-diagnostics';

type Point2 = { x: number; y: number };
let liveSelectionControllers = 0;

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

  hasPointerGesture(): boolean {
    return this.gesture !== null;
  }

  /** Detached vector snapshot. Group expansion happens before cloning. */
  snapshotSelectedStrokes(): Stroke[] {
    return this.selectedStrokes();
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
      const found = expandGroupedStrokeIds(
        this.engine.strokeManager.strokes,
        strokeIdsInBounds(this.engine.strokeManager.strokes, area),
      );
      if (!gesture.additive) this.selected.clear();
      for (const id of found) this.selected.add(id);
      this.selected = expandGroupedStrokeIds(this.engine.strokeManager.strokes, this.selected);
    } else if (gesture.changed && this.engine.strokeManager.commitReplace(gesture.before)) {
      this.options.commit();
    }
    this.gesture = null;
    this.refreshOverlay();
    this.options.selectionChanged?.();
    return true;
  }

  get isDragging(): boolean {
    return this.gesture !== null;
  }

  interrupt(): void {
    const gesture = this.gesture;
    this.closeContextMenu();
    if (!gesture) return;
    if (gesture.kind !== 'marquee' && gesture.changed) {
      this.engine.strokeManager.setStrokes(cloneStrokes(gesture.before));
      this.repaint();
    }
    this.gesture = null;
    this.refreshOverlay();
  }

  cancel(): void {
    this.interrupt();
    this.selected.clear();
    this.refreshOverlay();
    this.options.selectionChanged?.();
  }

  clearSelection(): void {
    this.gesture = null;
    this.selected.clear();
    this.closeContextMenu();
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
    const before = cloneStrokes(this.engine.strokeManager.strokes);
    this.engine.strokeManager.setStrokes([...this.engine.strokeManager.strokes, ...pasted]);
    return this.commitReplacement(before, new Set(pasted.map((stroke) => stroke.id)));
  }

  duplicateSelected(): boolean {
    const duplicates = this.clipboard.duplicate(this.selectedStrokes());
    if (duplicates.length === 0) return false;
    const before = cloneStrokes(this.engine.strokeManager.strokes);
    this.engine.strokeManager.setStrokes([...this.engine.strokeManager.strokes, ...duplicates]);
    return this.commitReplacement(before, new Set(duplicates.map((stroke) => stroke.id)));
  }

  groupSelected(): boolean {
    this.selected = expandGroupedStrokeIds(this.engine.strokeManager.strokes, this.selected);
    if (this.selected.size < 2) return false;
    const before = cloneStrokes(this.engine.strokeManager.strokes);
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
    const before = cloneStrokes(this.engine.strokeManager.strokes);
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
    this.doc.removeEventListener('pointerdown', this.onDocumentPointerDown, true);
    this.closeContextMenu();
    this.engine.setSelectionOverlay?.(null);
    this.gesture = null;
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
    if (event.key === 'Escape') {
      if (this.contextMenu) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.closeContextMenu();
      } else if (this.gesture || this.selected.size > 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.cancel();
      }
      return;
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
    const before = cloneStrokes(this.engine.strokeManager.strokes);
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
    const menu = this.doc.body.createDiv();
    menu.className = 'blackboard-selection-menu';
    menu.setAttribute('role', 'menu');
    menu.style.left = `${event.clientX}px`;
    menu.style.top = `${event.clientY}px`;
    const commands: Array<{
      label: string;
      shortcut?: string;
      enabled: boolean;
      run: () => boolean;
    }> = [
      { label: 'Copy', shortcut: 'Ctrl+C', enabled: true, run: () => this.copySelected() },
      { label: 'Cut', shortcut: 'Ctrl+X', enabled: true, run: () => this.cutSelected() },
      { label: 'Paste', shortcut: 'Ctrl+V', enabled: this.clipboard.hasContent(), run: () => this.paste() },
      { label: 'Duplicate', shortcut: 'Ctrl+D', enabled: true, run: () => this.duplicateSelected() },
      {
        label: 'Group',
        enabled: this.canGroupSelected(),
        run: () => this.groupSelected(),
      },
      {
        label: 'Ungroup',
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
      const button = menu.createEl('button');
      button.type = 'button';
      button.disabled = !command.enabled;
      button.setAttribute('role', 'menuitem');
      const label = button.createSpan();
      label.textContent = command.label;
      button.append(label);
      if (command.shortcut) {
        const shortcut = button.createEl('kbd');
        shortcut.textContent = command.shortcut;
        button.append(shortcut);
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
