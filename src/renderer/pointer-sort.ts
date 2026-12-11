import { isPrimaryContact } from '../core/pointer-samples';
import type { LibraryPlacement } from '../core/insertion';

export function dropPosition(fraction: number, acceptsInside: boolean): LibraryPlacement {
  if (acceptsInside && fraction >= 0.25 && fraction <= 0.75) return 'inside';
  return fraction < 0.5 ? 'before' : 'after';
}

interface Drop {
  element: HTMLElement;
  id: string | null;
  position: LibraryPlacement;
}

export function bindPointerSort(
  list: HTMLElement,
  onDrop: (source: HTMLElement, target: Drop) => void,
): void {
  const view = list.ownerDocument.defaultView!;
  let drag: { source: HTMLElement; pointer: number; x: number; y: number; active: boolean } | null = null;
  let target: Drop | null = null;
  let suppressClick = false;

  function selectTarget(next: Drop | null): void {
    target?.element.removeAttribute('data-insertion');
    target = next;
    if (target) target.element.dataset.insertion = target.position;
  }

  function findTarget(event: PointerEvent, source: HTMLElement): Drop | null {
    const hit = list.ownerDocument.elementFromPoint(event.clientX, event.clientY);
    if (!hit || !list.contains(hit)) return null;
    const row = hit.closest<HTMLElement>('[data-sort-id]');
    if (!row) return { element: list, id: null, position: 'inside' };
    if (row === source) return null;
    const bounds = row.getBoundingClientRect();
    const acceptsInside = row.dataset.sortKind === 'folder' ||
      (row.dataset.sortKind === 'notebook' && source.dataset.sortKind === 'board');
    const position = dropPosition((event.clientY - bounds.top) / bounds.height, acceptsInside);
    return { element: row, id: row.dataset.sortId!, position };
  }

  function finish(commit: boolean): void {
    if (!drag) return;
    const { source, pointer, active } = drag;
    const drop = target;
    drag = null;
    source.classList.remove('dragging');
    if (list.hasPointerCapture?.(pointer)) list.releasePointerCapture(pointer);
    selectTarget(null);
    if (active) suppressClick = true;
    if (commit && active && drop) onDrop(source, drop);
  }

  list.addEventListener('pointerdown', (event) => {
    suppressClick = false;
    if (drag || !isPrimaryContact(event) || !(event.target instanceof Element) ||
        !event.target.closest('.doc-open, .page-open')) return;
    const source = event.target.closest<HTMLElement>('[data-sort-id]');
    if (source) drag = { source, pointer: event.pointerId, x: event.clientX, y: event.clientY, active: false };
  });
  view.addEventListener('pointermove', (event) => {
    if (!drag || drag.pointer !== event.pointerId) return;
    if (!drag.source.isConnected) { finish(false); return; }
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      drag.active = true;
      drag.source.classList.add('dragging');
      try { list.setPointerCapture(event.pointerId); } catch { /* synthetic events still reach the window */ }
    }
    event.preventDefault();
    selectTarget(findTarget(event, drag.source));
  }, true);
  view.addEventListener('pointerup', (event) => {
    if (drag?.pointer !== event.pointerId) return;
    if (drag.active) selectTarget(findTarget(event, drag.source));
    finish(true);
  }, true);
  view.addEventListener('pointercancel', (event) => {
    if (drag?.pointer === event.pointerId) finish(false);
  }, true);
  list.addEventListener('lostpointercapture', (event) => {
    if (event.target === list && drag?.pointer === event.pointerId) finish(false);
  });
  view.addEventListener('blur', () => finish(false));
  view.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && drag?.active) {
      event.preventDefault();
      finish(false);
    }
  }, true);
  // Capture can retarget the release click to the list rather than to the source row.
  view.addEventListener('click', (event) => {
    if (!suppressClick || !(event.target instanceof Node) || !list.contains(event.target)) return;
    const pointerClick = event.detail > 0 || (event instanceof PointerEvent && event.pointerType !== '');
    if (pointerClick) {
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
}
