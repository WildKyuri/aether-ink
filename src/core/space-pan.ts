import type { DrawingEngine } from './drawing-engine';
import { isPrimaryContact } from './pointer-samples';

/** Space-drag pan, routed through the surface's own pointer pipeline before any tool. */
export class SpacePan {
  private manual = false;
  private held = false;
  private drag: { id: number; x: number; y: number; scaleX: number; scaleY: number; moving: boolean } | null = null;
  private readonly doc: Document;

  constructor(
    private element: HTMLElement,
    private engine: Pick<DrawingEngine, 'panBy'>,
    private isAvailable: () => boolean,
    private onStart: () => void,
    private onModeChange: (active: boolean) => void,
  ) {
    this.doc = element.ownerDocument;
    this.doc.addEventListener('keydown', this.keyDown, true);
    this.doc.addEventListener('keyup', this.keyUp, true);
    this.doc.addEventListener('focusin', this.focusIn, true);
    this.doc.addEventListener('visibilitychange', this.visibilityChange);
    this.doc.defaultView?.addEventListener('blur', this.reset);
    element.addEventListener('lostpointercapture', this.lostCapture);
  }

  get enabled(): boolean {
    return this.manual;
  }

  get active(): boolean {
    return this.manual || this.held;
  }

  setEnabled(enabled: boolean): void {
    const wasActive = this.active;
    this.manual = enabled;
    this.held = false;
    this.releasePointer();
    if (wasActive !== this.active) this.onModeChange(this.active);
  }

  private setHeld(held: boolean): void {
    const wasActive = this.active;
    this.held = held;
    if (wasActive !== this.active) this.onModeChange(this.active);
  }

  private readonly keyDown = (event: KeyboardEvent): void => {
    if (event.code !== 'Space' || event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    if (target?.isContentEditable ||
        target?.closest?.('input, textarea, select, button, a, [contenteditable="true"]')) return;
    if (!this.element.isConnected || !this.isAvailable()) return;
    if (!event.repeat) this.setHeld(true);
    if (this.held) event.preventDefault();
  };

  private readonly keyUp = (event: KeyboardEvent): void => {
    if (event.code !== 'Space') return;
    this.setHeld(false);
    // The same pointer stays ours until it lifts, even if Space is pressed again.
    if (this.drag && !this.enabled) this.drag.moving = false;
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

  pointerDown(event: PointerEvent): boolean {
    if (!this.active || this.drag || !isPrimaryContact(event) ||
        !this.element.isConnected || !this.isAvailable()) return false;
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
    if (!this.element.isConnected || !this.isAvailable()) this.reset();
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
    if (event.type === 'pointercancel') this.setHeld(false);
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
    this.setHeld(false);
    this.releasePointer();
  };

  destroy(): void {
    this.reset();
    this.doc.removeEventListener('keydown', this.keyDown, true);
    this.doc.removeEventListener('keyup', this.keyUp, true);
    this.doc.removeEventListener('focusin', this.focusIn, true);
    this.doc.removeEventListener('visibilitychange', this.visibilityChange);
    this.doc.defaultView?.removeEventListener('blur', this.reset);
    this.element.removeEventListener('lostpointercapture', this.lostCapture);
  }
}
