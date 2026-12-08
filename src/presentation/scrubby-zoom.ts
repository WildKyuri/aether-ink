import type { DrawingEngine } from '../infrastructure/canvas-renderer';

const ZOOM_SENSITIVITY = 0.01;

function isInteractiveTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el?.instanceOf?.(HTMLElement)) return false;
  return el.isContentEditable ||
    !!el.closest('input, textarea, select, button, a, [role="button"], [contenteditable="true"], .cm-editor');
}

interface NavigationOptions {
  canPan?(): boolean;
  pan?(dx: number, dy: number): void;
  suspend?(): void;
  resume?(): void;
}

const windowInput = new WeakMap<Document, {
  handlers: Set<(visible: boolean) => void>;
  dispose: () => void;
}>();

function observeWindowInput(doc: Document, handler: (visible: boolean) => void): () => void {
  let binding = windowInput.get(doc);
  if (!binding) {
    const win = doc.defaultView;
    const handlers = new Set<(visible: boolean) => void>();
    const dispatch = (visible: boolean) => { for (const fn of handlers) fn(visible); };
    const blur = () => dispatch(false);
    const focus = () => dispatch(!doc.hidden);
    win?.addEventListener('blur', blur);
    win?.addEventListener('focus', focus);
    // Settle interrupted input before the plugin's visibility handler flushes the store.
    doc.addEventListener('visibilitychange', focus, true);
    binding = { handlers, dispose: () => {
      win?.removeEventListener('blur', blur);
      win?.removeEventListener('focus', focus);
      doc.removeEventListener('visibilitychange', focus, true);
      windowInput.delete(doc);
    } };
    windowInput.set(doc, binding);
  }
  const { handlers, dispose } = binding;
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
    if (!handlers.size) dispose();
  };
}

/**
 * Temporary Photoshop-style scrubby zoom. Pointer events are passed in by the surface's
 * existing input pipeline, so zoom always wins before drawing and no second event system races
 * the pen handlers.
 */
export class ScrubbyZoom {
  private keyDown: 'KeyZ' | 'Space' | null = null;
  private gesture: 'KeyZ' | 'Space' | null = null;
  private pointerId: number | null = null;
  private previousX = 0;
  private previousY = 0;
  private scaleX = 1;
  private scaleY = 1;
  private anchorX = 0;
  private anchorY = 0;
  private readonly onKeyDown: (event: KeyboardEvent) => void;
  private readonly onKeyUp: (event: KeyboardEvent) => void;
  private readonly stopObservingWindow: () => void;

  constructor(
    private doc: Document,
    private element: HTMLElement,
    private engine: Pick<DrawingEngine, 'zoomAt'>,
    private isKeyboardContextActive: () => boolean,
    private onInteraction: () => void = () => {},
    private navigation: NavigationOptions = {},
  ) {
    this.onKeyDown = (event) => {
      const key = event.code;
      if (key !== 'KeyZ' && (key !== 'Space' || !this.navigation.pan)) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented ||
          isInteractiveTarget(event.target) || !this.isKeyboardContextActive()) return;
      if (!event.repeat) this.keyDown = key;
      event.preventDefault();
      if (key === 'KeyZ') event.stopImmediatePropagation();
    };
    this.onKeyUp = (event) => {
      if (event.code !== this.keyDown) return;
      if (event.code === 'KeyZ') this.reset();
      else {
        this.keyDown = null;
        this.gesture = null;
      }
    };
    this.stopObservingWindow = observeWindowInput(doc, (visible) => {
      this.reset();
      this.navigation.suspend?.();
      if (visible) this.navigation.resume?.();
    });
    this.doc.addEventListener('keydown', this.onKeyDown, true);
    this.doc.addEventListener('keyup', this.onKeyUp, true);
  }

  pointerDown(event: PointerEvent): boolean {
    if (!this.keyDown || this.pointerId !== null || !this.isKeyboardContextActive()) return false;
    if (event.pointerType === 'touch' || event.button !== 0 || !this.element.contains(event.target as Node)) {
      return false;
    }
    if (this.keyDown === 'Space' && (event.pointerType !== 'mouse' || this.navigation.canPan?.() === false)) return false;
    const rect = this.element.getBoundingClientRect();
    this.scaleX = rect.width && this.element.clientWidth ? this.element.clientWidth / rect.width : 1;
    this.scaleY = rect.height && this.element.clientHeight ? this.element.clientHeight / rect.height : 1;
    this.pointerId = event.pointerId;
    this.gesture = this.keyDown;
    this.previousX = event.clientX;
    this.previousY = event.clientY;
    this.anchorX = (event.clientX - rect.left) * this.scaleX;
    this.anchorY = (event.clientY - rect.top) * this.scaleY;
    this.onInteraction();
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  pointerMove(event: PointerEvent): boolean {
    if (event.pointerId !== this.pointerId) return false;
    if (!this.isKeyboardContextActive()) {
      this.reset();
    } else if (this.gesture && this.gesture === this.keyDown) {
      const dx = event.clientX - this.previousX;
      const dy = event.clientY - this.previousY;
      if (this.gesture === 'Space') {
        if (dx || dy) this.navigation.pan?.(dx * this.scaleX, dy * this.scaleY);
      } else if (dx) {
        this.engine.zoomAt(Math.exp(dx * ZOOM_SENSITIVITY), this.anchorX, this.anchorY);
      }
    }
    this.previousX = event.clientX;
    this.previousY = event.clientY;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  pointerEnd(event: PointerEvent): boolean {
    if (event.pointerId !== this.pointerId) return false;
    this.pointerId = null;
    this.gesture = null;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  destroy(): void {
    this.reset();
    this.doc.removeEventListener('keydown', this.onKeyDown, true);
    this.doc.removeEventListener('keyup', this.onKeyUp, true);
    this.stopObservingWindow();
  }

  reset(): void {
    this.keyDown = null;
    this.gesture = null;
    this.pointerId = null;
  }
}
