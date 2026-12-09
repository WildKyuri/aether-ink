/** The parts of a pointer event the stroke pipeline reads. DOM-free so it can be tested. */
export interface PointerSampleLike {
  readonly pointerType: string;
  readonly buttons: number;
  readonly pressure: number;
  readonly clientX: number;
  readonly clientY: number;
  getCoalescedEvents?(): PointerSampleLike[];
}

/**
 * Touch never draws (it pans and pinches). Pen, mouse and every device Chromium reports without
 * a pointer type draw: some tablet drivers identify the stylus as a plain mouse, and a filter
 * that only accepted 'pen' or 'mouse' dropped the start of those strokes.
 */
export function isDrawingPointer(pointerType: string): boolean {
  return pointerType !== 'touch';
}

/**
 * Accept the primary button or reported pressure, including tablets identified as mice.
 */
export function isInContact(event: PointerSampleLike): boolean {
  return isDrawingPointer(event.pointerType) && ((event.buttons & 1) !== 0 || event.pressure > 0);
}

export function isPrimaryContact(event: PointerSampleLike & { readonly button: number }): boolean {
  return (event.button === 0 || (event.pointerType === 'pen' && event.button === -1)) && isInContact(event);
}

/** Real pressure when the device reports it; a neutral value when it does not. */
export function pressureOf(event: PointerSampleLike): number {
  const pressure = event.pressure;
  if (!Number.isFinite(pressure) || pressure <= 0) return 0.5;
  return pressure > 1 ? 1 : pressure;
}

/** Zero can be a real light contact when the primary button is still down. */
export function hasContactPressure(event: PointerSampleLike): boolean {
  return Number.isFinite(event.pressure) && event.pressure >= 0 && event.pressure <= 1 &&
    (event.pointerType === 'pen' || (event.pressure > 0 && event.pressure !== 0.5));
}

/**
 * Coordinates for one pointer event, in order. Chrome's coalesced samples are used when the
 * device provides them; `getCoalescedEvents` can return an empty list (pointerdown, some
 * drivers) or throw, and then the event itself is the only sample. Pen hover samples are
 * dropped so moving the stylus above the tablet never extends a stroke.
 */
export function strokeSamples(
  event: PointerSampleLike,
  highFidelity: boolean,
): PointerSampleLike[] {
  let coalesced: PointerSampleLike[] = [];
  if (highFidelity) {
    try {
      coalesced = event.getCoalescedEvents?.() ?? [];
    } catch {
      coalesced = [];
    }
  }
  return (coalesced.length > 0 ? coalesced : [event]).filter(isInContact);
}
