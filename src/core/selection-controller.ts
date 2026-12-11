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
  selectionHandleBounds,
  strokeAtPoint,
  strokeIdsInArea,
  type SelectionPoint as Point2,
} from './selection-geometry';
import type { DrawingEngine } from './drawing-engine';
import { sharedVectorClipboard, type VectorClipboard } from './vector-clipboard';
import { performanceDiagnostics } from './performance-diagnostics';
import { isPrimaryContact } from './pointer-samples';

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
      lasso: Point2[] | null;
      bounds: Bounds | null;
    }
  | (TransformGesture & { kind: 'move' })
  | (TransformGesture & { kind: 'scale'; anchor: Point2 });

export interface SelectionControllerOptions {
  isActive(): boolean;
  isSurfaceActive?(): boolean;
  activate(): void;
  activateForPaste?(): void;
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
  lasso = false;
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
    return cloneStrokes(this.selectedStrokes());
  }

  pointerDown(event: PointerEvent): boolean {
    if (!this.options.isActive() || this.gesture || !isPrimaryContact(event)) return false;
    this.options.activate();
    const point = this.point(event);
    const bounds = this.bounds();
    const scale = this.engine.getViewTransform().scale;
    const handles = !event.shiftKey && bounds ? selectionHandleBounds(bounds, scale) : null;
    const corner = handles ? cornerAtPoint(point.x, point.y, handles, 9 / scale) : null;
    if (bounds && corner) {
      this.gesture = {
        kind: 'scale',
        pointerId: event.pointerId,
        start: point,
        anchor: oppositeCorner(bounds, corner),
        bounds,
        preview: null,
      };
    } else if (bounds && handles && pointInBounds(point.x, point.y, handles)) {
      const strokes = this.engine.strokeManager.strokes;
      const hit = strokeAtPoint(strokes, point, 4 / scale);
      // The space between selected strokes can contain unrelated ink.
      if (hit && !this.selected.has(hit.id)) {
        this.selected = expandGroupedStrokeIds(strokes, new Set([hit.id]));
        this.options.selectionChanged?.();
      }
      this.gesture = {
        kind: 'move',
        pointerId: event.pointerId,
        start: point,
        bounds: this.bounds() ?? bounds,
        preview: null,
      };
    } else {
      this.gesture = {
        kind: 'marquee',
        pointerId: event.pointerId,
        start: point,
        current: point,
        additive: event.shiftKey,
        lasso: this.lasso ? [point] : null,
        bounds,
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
    this.updateGesture(gesture, this.point(event));
    if (gesture.kind !== 'marquee' && gesture.preview) {
      this.engine.setSelectionTransform({ ids: this.selected, view: gesture.preview });
    }
    this.refreshOverlay();
    return true;
  }

  private updateGesture(gesture: Gesture, point: Point2, final = false): void {
    if (gesture.kind === 'marquee') {
      gesture.current = point;
      const last = gesture.lasso?.at(-1);
      if (last && (final || Math.hypot(point.x - last.x, point.y - last.y) >= 2 / this.engine.getViewTransform().scale)) {
        gesture.lasso!.push(point);
      }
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
  }

  pointerEnd(event: PointerEvent): boolean {
    const gesture = this.gesture;
    if (!gesture || gesture.pointerId !== event.pointerId) return false;
    if (event.type === 'pointercancel') {
      this.interrupt();
      return true;
    }
    const point = this.point(event);
    this.updateGesture(gesture, point, true);
    const tolerance = 4 / this.engine.getViewTransform().scale;
    const click = Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) < tolerance;
    const strokes = this.engine.strokeManager.strokes;
    if (gesture.kind === 'marquee' || (gesture.kind === 'move' && click)) {
      const path = gesture.kind === 'marquee' ? gesture.lasso : null;
      let area = normalizedBounds(gesture.start.x, gesture.start.y, point.x, point.y);
      if (path) {
        let minX = area.x, minY = area.y, maxX = area.x + area.width, maxY = area.y + area.height;
        for (const { x, y } of path) {
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
        area = normalizedBounds(minX, minY, maxX, maxY);
      }
      const isClick = area.width < tolerance && area.height < tolerance;
      const hit = isClick ? strokeAtPoint(strokes, point, tolerance) : undefined;
      const ids = isClick ? new Set(hit ? [hit.id] : []) : strokeIdsInArea(strokes, area, path ?? undefined);
      const found = expandGroupedStrokeIds(strokes, ids);
      if (gesture.kind === 'marquee' && gesture.additive) {
        for (const id of found) {
          if (this.selected.has(id)) this.selected.delete(id);
          else this.selected.add(id);
        }
      } else if (gesture.kind !== 'move' || !hit || !this.selected.has(hit.id)) {
        this.selected = found;
      }
    } else if (gesture.preview) {
      const { scale, offsetX, offsetY } = gesture.preview;
      const before = this.engine.strokeManager.strokes;
      if (Math.abs(scale - 1) > 1e-9 || Math.abs(offsetX) > 1e-9 || Math.abs(offsetY) > 1e-9) {
        this.engine.strokeManager.setStrokes(gesture.kind === 'move'
          ? moveSelected(before, this.selected, offsetX, offsetY)
          : scaleSelected(before, this.selected, gesture.anchor, scale));
        if (this.engine.strokeManager.commitReplace(before)) {
          this.repaint();
          this.options.commit();
        }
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
    this.options.activateForPaste?.();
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
    if (!this.canGroupSelected()) return false;
    const before = this.engine.strokeManager.strokes;
    const groupId = crypto.randomUUID();
    this.engine.strokeManager.setStrokes(this.engine.strokeManager.strokes.map((stroke) =>
      this.selected.has(stroke.id) ? { ...stroke, groupId } : stroke));
    return this.commitReplacement(before, new Set(this.selected));
  }

  canGroupSelected(): boolean {
    if (this.selected.size < 2) return false;
    const groupIds = new Set(this.selectedStrokes().map(stroke => stroke.groupId));
    return groupIds.size > 1 || groupIds.has(undefined);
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
    if (event.defaultPrevented || this.doc.querySelector('dialog[open]') || this.isTextInput(event.target)) return;
    if (event.key === 'Escape' && this.contextMenu) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.closeContextMenu(true);
      return;
    }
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
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      if (this.gesture || event.repeat || !this.options.isSurfaceActive?.()) return;
      if (event.code === 'KeyV' && !event.shiftKey) {
        if (this.paste()) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }
      if (!this.options.isActive()) return;
      const operation = event.code === 'KeyC' && !event.shiftKey
        ? () => this.copySelected()
        : event.code === 'KeyX' && !event.shiftKey
          ? () => this.cutSelected()
          : event.code === 'KeyD' && !event.shiftKey
              ? () => this.duplicateSelected()
              : event.code === 'KeyG'
                ? () => event.shiftKey ? this.ungroupSelected() : this.groupSelected()
                : null;
      if (operation?.()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
    }
    if (!this.options.isActive() || event.altKey || event.ctrlKey || event.metaKey ||
        (event.key !== 'Delete' && event.key !== 'Backspace')) return;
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
    return this.engine.strokeManager.strokes.filter((stroke) => this.selected.has(stroke.id));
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
    if (!this.options.isActive() || this.selected.size === 0 || this.gesture) return;
    const target = event.target as Node | null;
    if (!target || !this.container.contains(target)) return;
    const bounds = this.bounds();
    const keyboard = event.button === 0 && event.clientX === 0 && event.clientY === 0;
    const scale = this.engine.getViewTransform().scale;
    const point = this.point(event);
    if (!bounds || (!keyboard && !pointInBounds(point.x, point.y, selectionHandleBounds(bounds, scale)))) return;
    event.preventDefault();
    event.stopPropagation();
    this.options.activate();
    this.closeContextMenu();
    const menu = this.doc.createElement('div');
    menu.className = 'aether-selection-menu';
    menu.setAttribute('role', 'menu');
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
        shortcut: 'Ctrl+G',
        enabled: this.canGroupSelected(),
        run: () => this.groupSelected(),
      },
      {
        label: 'Desagrupar',
        shortcut: 'Ctrl+Shift+G',
        enabled: this.canUngroupSelected(),
        run: () => this.ungroupSelected(),
      },
      { label: 'Eliminar', shortcut: 'Supr', enabled: true, run: () => this.deleteSelected() },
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
        this.closeContextMenu(true);
        command.run();
      });
      menu.appendChild(button);
    }
    this.doc.body.appendChild(menu);
    this.contextMenu = menu;
    const viewport = this.doc.documentElement;
    const rect = menu.getBoundingClientRect();
    const surface = this.container.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(keyboard ? surface.left + 12 : event.clientX, viewport.clientWidth - rect.width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(keyboard ? surface.top + 12 : event.clientY, viewport.clientHeight - rect.height - 4))}px`;
    menu.querySelector('button')?.focus();
    menu.addEventListener('keydown', (key) => {
      const buttons = Array.from(menu.querySelectorAll('button:not(:disabled)')) as HTMLButtonElement[];
      const current = buttons.indexOf(this.doc.activeElement as HTMLButtonElement);
      const delta = key.key === 'ArrowDown' ? 1 : key.key === 'ArrowUp' ? -1 : 0;
      if (delta) {
        key.preventDefault();
        buttons[(current + delta + buttons.length) % buttons.length]?.focus();
      } else if (key.key === 'Tab') {
        this.closeContextMenu(true);
      }
    });
  }

  private closeContextMenu(restoreFocus = false): void {
    if (restoreFocus && this.contextMenu) this.container.focus({ preventScroll: true });
    this.contextMenu?.remove();
    this.contextMenu = null;
  }

  private point(event: Pick<MouseEvent, 'clientX' | 'clientY'>): Point2 {
    const [x, y] = this.engine.screenToDrawing(event.clientX, event.clientY, this.container);
    return { x, y };
  }

  private bounds(): Bounds | null {
    return boundsForStrokeIds(this.engine.strokeManager.strokes, this.selected);
  }

  private refreshOverlay(): void {
    const gesture = this.gesture;
    const marquee = gesture?.kind === 'marquee' && !gesture.lasso
      ? normalizedBounds(
          gesture.start.x,
          gesture.start.y,
          gesture.current.x,
          gesture.current.y,
        )
      : null;
    let bounds = gesture ? gesture.bounds : this.bounds();
    if (bounds && gesture && gesture.kind !== 'marquee' && gesture.preview) {
      const { scale, offsetX, offsetY } = gesture.preview;
      bounds = {
        x: bounds.x * scale + offsetX,
        y: bounds.y * scale + offsetY,
        width: bounds.width * scale,
        height: bounds.height * scale,
      };
    }
    this.engine.setSelectionOverlay(bounds, marquee, gesture?.kind === 'marquee' ? gesture.lasso : null);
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
