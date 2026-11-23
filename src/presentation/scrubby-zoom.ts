import type { DrawingEngine } from '../infrastructure/canvas-renderer';

const ZOOM_SENSITIVITY = 0.01;

function isInteractiveTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el?.instanceOf?.(HTMLElement)) return false;
  return el.isContentEditable ||
    !!el.closest('input, textarea, select, button, a, [role="button"], [contenteditable="true"]');
}

/**
 * Temporary Photoshop-style scrubby zoom. Pointer events are passed in by the surface's
 * existing input pipeline, so zoom always wins before drawing and no second event system races
 * the pen handlers.
 */
export class ScrubbyZoom {
  private keyDown = false;
  private pointerId: number | null = null;
  private previousX = 0;
  private anchorX = 0;
  private anchorY = 0;
  private readonly onKeyDown: (event: KeyboardEvent) => void;
  private readonly onKeyUp: (event: KeyboardEvent) => void;
  private readonly onBlur: () => void;
  private readonly onVisibility: () => void;

  constructor(
    private doc: Document,
    private element: HTMLElement,
    private engine: Pick<DrawingEngine, 'zoomAt'>,
    private isKeyboardContextActive: () => boolean,
    private onInteraction: () => void = () => {},
  ) {
    this.onKeyDown = (event) => {
      if (event.code !== 'KeyZ' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.repeat || isInteractiveTarget(event.target) || !this.isKeyboardContextActive()) return;
      this.keyDown = true;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    this.onKeyUp = (event) => {
      if (event.code === 'KeyZ') this.reset();
    };
    this.onBlur = () => this.reset();
    this.onVisibility = () => {
      if (this.doc.hidden) this.reset();
    };
    this.doc.addEventListener('keydown', this.onKeyDown, true);
    this.doc.addEventListener('keyup', this.onKeyUp, true);
    this.doc.defaultView?.addEventListener('blur', this.onBlur);
    this.doc.addEventListener('visibilitychange', this.onVisibility);
  }

  pointerDown(event: PointerEvent): boolean {
    if (!this.keyDown || this.pointerId !== null || !this.isKeyboardContextActive()) return false;
    if (event.pointerType === 'touch' || event.button !== 0 || !this.element.contains(event.target as Node)) {
      return false;
    }
    const rect = this.element.getBoundingClientRect();
    const scaleX = rect.width ? this.element.clientWidth / rect.width : 1;
    const scaleY = rect.height ? this.element.clientHeight / rect.height : 1;
    this.pointerId = event.pointerId;
    this.previousX = event.clientX;
    this.anchorX = (event.clientX - rect.left) * scaleX;
    this.anchorY = (event.clientY - rect.top) * scaleY;
    this.onInteraction();
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  pointerMove(event: PointerEvent): boolean {
    if (event.pointerId !== this.pointerId) return false;
    if (!this.isKeyboardContextActive()) {
      this.pointerId = null;
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    const dx = event.clientX - this.previousX;
    this.previousX = event.clientX;
    if (dx) this.engine.zoomAt(Math.exp(dx * ZOOM_SENSITIVITY), this.anchorX, this.anchorY);
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  pointerEnd(event: PointerEvent): boolean {
    if (event.pointerId !== this.pointerId) return false;
    this.pointerId = null;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  destroy(): void {
    this.reset();
    this.doc.removeEventListener('keydown', this.onKeyDown, true);
    this.doc.removeEventListener('keyup', this.onKeyUp, true);
    this.doc.defaultView?.removeEventListener('blur', this.onBlur);
    this.doc.removeEventListener('visibilitychange', this.onVisibility);
  }

  private reset(): void {
    this.keyDown = false;
    this.pointerId = null;
  }
}
