import type { DrawingEngine } from '../infrastructure/canvas-renderer';
import type { SurfaceManager } from './surface-manager';

/** Space uses the surface's existing pointer pipeline, before any editing tool. */
export class SpacePan {
  private held = false;
  private drag: { id: number; x: number; y: number; scaleX: number; scaleY: number; moving: boolean } | null = null;
  private readonly doc: Document;
  private readonly stopWatchingSurface?: () => void;

  constructor(
    private element: HTMLElement,
    private engine: Pick<DrawingEngine, 'panBy'>,
    private isActive: () => boolean,
    private canStart: (event: PointerEvent) => boolean,
    private onStart: () => void,
    manager?: SurfaceManager | null,
  ) {
    this.doc = element.ownerDocument;
    this.doc.addEventListener('keydown', this.keyDown, true);
    this.doc.addEventListener('keyup', this.keyUp, true);
    this.doc.addEventListener('focusin', this.focusIn, true);
    this.doc.addEventListener('visibilitychange', this.visibilityChange);
    this.doc.defaultView?.addEventListener('blur', this.reset);
    element.addEventListener('lostpointercapture', this.lostCapture);
    this.stopWatchingSurface = manager?.onChange?.(() => {
      if ((this.held || this.drag) && !this.isActive()) this.reset();
    });
  }

  private readonly keyDown = (event: KeyboardEvent): void => {
    if (event.code !== 'Space' || event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    if (target?.isContentEditable ||
        target?.closest?.('input, textarea, select, button, a, [contenteditable="true"], .cm-editor, .modal-container')) return;
    if (!this.element.isConnected || !this.isActive()) return;
    if (!event.repeat) this.held = true;
    if (this.held) event.preventDefault();
  };

  private readonly keyUp = (event: KeyboardEvent): void => {
    if (event.code !== 'Space') return;
    this.held = false;
    // The same pointer stays ours until it lifts, even if Space is pressed again.
    if (this.drag) this.drag.moving = false;
  };

  private readonly focusIn = (event: FocusEvent): void => {
    if (!this.element.contains(event.target as Node)) this.reset();
  };

  private readonly visibilityChange = (): void => {
    if (this.doc.hidden) this.reset();
  };

  private readonly lostCapture = (event: PointerEvent): void => {
    if (this.drag?.id === event.pointerId) this.reset();
  };

  pointerDownOnCanvasMover(event: PointerEvent): void {
    const mover = event.target as HTMLElement | null;
    if (!this.held || !mover?.classList?.contains('canvas-mover') ||
        mover.parentElement !== this.element.closest('.canvas-wrapper')) return;
    // Obsidian covers Canvas with its own Space-drag layer. Keep its native pan unless
    // the topmost element beneath that layer belongs to this drawing.
    const hit = this.doc.elementsFromPoint?.(event.clientX, event.clientY).find((el) => el !== mover);
    if (hit && this.element.contains(hit)) this.pointerDown(event);
  }

  pointerDown(event: PointerEvent): boolean {
    if (!this.held || this.drag || event.button !== 0 || !this.element.isConnected ||
        !this.isActive() || !this.canStart(event)) return false;
    const rect = this.element.getBoundingClientRect();
    this.drag = {
      id: event.pointerId, x: event.clientX, y: event.clientY, moving: true,
      scaleX: rect.width && this.element.clientWidth ? this.element.clientWidth / rect.width : 1,
      scaleY: rect.height && this.element.clientHeight ? this.element.clientHeight / rect.height : 1,
    };
    try {
      this.element.setPointerCapture?.(event.pointerId);
    } catch {
      // Document-level pointer handlers still receive the gesture if capture is unavailable.
    }
    this.onStart();
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  pointerMove(event: PointerEvent): boolean {
    const drag = this.drag;
    if (drag?.id !== event.pointerId) return false;
    if (!this.element.isConnected || !this.isActive()) this.reset();
    else if (drag.moving) {
      const dx = (event.clientX - drag.x) * drag.scaleX;
      const dy = (event.clientY - drag.y) * drag.scaleY;
      drag.x = event.clientX;
      drag.y = event.clientY;
      if (dx || dy) this.engine.panBy(dx, dy);
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  pointerEnd(event: PointerEvent): boolean {
    if (this.drag?.id !== event.pointerId) return false;
    if (event.type === 'pointercancel') this.held = false;
    this.releasePointer();
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  private releasePointer(): void {
    const drag = this.drag;
    this.drag = null;
    if (drag && this.element.hasPointerCapture?.(drag.id)) this.element.releasePointerCapture(drag.id);
  }

  readonly reset = (): void => {
    this.held = false;
    this.releasePointer();
  };

  destroy(): void {
    this.reset();
    this.stopWatchingSurface?.();
    this.doc.removeEventListener('keydown', this.keyDown, true);
    this.doc.removeEventListener('keyup', this.keyUp, true);
    this.doc.removeEventListener('focusin', this.focusIn, true);
    this.doc.removeEventListener('visibilitychange', this.visibilityChange);
    this.doc.defaultView?.removeEventListener('blur', this.reset);
    this.element.removeEventListener('lostpointercapture', this.lostCapture);
  }
}
