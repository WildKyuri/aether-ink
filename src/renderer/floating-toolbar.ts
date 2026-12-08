import { isPrimaryContact } from '../core/pointer-samples';

type Position = { x: number; y: number };
type ToolbarState = Position & { collapsed: boolean };

const STORAGE_KEY = 'aether-ink.writing-toolbar';
const DEFAULT_STATE: ToolbarState = { x: 0.5, y: 0, collapsed: false };
const KEY_OFFSETS = new Map<string, Position>([
  ['ArrowLeft', { x: -16, y: 0 }],
  ['ArrowRight', { x: 16, y: 0 }],
  ['ArrowUp', { x: 0, y: -16 }],
  ['ArrowDown', { x: 0, y: 16 }],
]);

const clamp = (value: number): number => Math.min(1, Math.max(0, value));

function restoreState(): ToolbarState {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<ToolbarState> | null;
    return {
      x: typeof saved?.x === 'number' && Number.isFinite(saved.x) ? clamp(saved.x) : DEFAULT_STATE.x,
      y: typeof saved?.y === 'number' && Number.isFinite(saved.y) ? clamp(saved.y) : DEFAULT_STATE.y,
      collapsed: saved?.collapsed === true,
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function bindFloatingToolbar(
  area: HTMLElement, toolbar: HTMLElement, view: HTMLElement, surface: HTMLElement,
): void {
  const grip = toolbar.querySelector<HTMLButtonElement>('#toolbar-grip')!;
  const toggle = toolbar.querySelector<HTMLButtonElement>('#toolbar-toggle')!;
  const tools = toolbar.querySelector<HTMLElement>('#toolbar-tools')!;
  const inset = Number.parseFloat(getComputedStyle(area).getPropertyValue('--floating-inset'));
  const state = restoreState();
  let drag: { id: number; offsetX: number; offsetY: number; before: Position } | null = null;

  function save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // The current layout still works if Chromium storage is unavailable.
    }
  }

  function travel(): Position {
    return {
      x: Math.max(0, area.clientWidth - toolbar.offsetWidth - 2 * inset),
      y: Math.max(0, area.clientHeight - toolbar.offsetHeight - view.offsetHeight - 3 * inset),
    };
  }

  function place(range = travel()): void {
    toolbar.style.left = `${inset + range.x * state.x}px`;
    toolbar.style.top = `${inset + range.y * state.y}px`;
  }

  function moveTo(left: number, top: number): void {
    const range = travel();
    if (range.x) state.x = clamp((left - inset) / range.x);
    if (range.y) state.y = clamp((top - inset) / range.y);
    place(range);
  }

  function syncCollapsed(): void {
    tools.hidden = state.collapsed;
    const label = state.collapsed ? 'Expandir herramientas' : 'Contraer herramientas';
    toggle.title = label;
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('aria-expanded', String(!state.collapsed));
    place();
  }

  function finishDrag(commit: boolean): void {
    if (!drag) return;
    const { id, before } = drag;
    drag = null;
    if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
    if (commit) save();
    else {
      state.x = before.x;
      state.y = before.y;
      place();
    }
  }

  grip.addEventListener('pointerdown', (event) => {
    const touch = event.pointerType === 'touch' && event.button === 0;
    if (drag || (!touch && !isPrimaryContact(event))) return;
    const box = toolbar.getBoundingClientRect();
    drag = {
      id: event.pointerId,
      offsetX: event.clientX - box.left,
      offsetY: event.clientY - box.top,
      before: { x: state.x, y: state.y },
    };
    event.preventDefault();
    grip.focus({ preventScroll: true });
    try {
      grip.setPointerCapture(event.pointerId);
    } catch {
      // Window listeners still track this pointer if capture is unavailable.
    }
  });

  window.addEventListener('pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const box = area.getBoundingClientRect();
    moveTo(event.clientX - box.left - drag.offsetX, event.clientY - box.top - drag.offsetY);
  }, true);
  window.addEventListener('pointerup', (event) => {
    if (drag?.id === event.pointerId) finishDrag(true);
  }, true);
  window.addEventListener('pointercancel', (event) => {
    if (drag?.id === event.pointerId) finishDrag(false);
  }, true);
  grip.addEventListener('lostpointercapture', (event) => {
    if (drag?.id === event.pointerId) finishDrag(false);
  });
  window.addEventListener('blur', () => finishDrag(false));
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') finishDrag(false);
  }, true);

  for (const bar of [toolbar, view]) {
    bar.addEventListener('pointerdown', (event) => {
      const target = event.target;
      if (event.pointerType !== 'pen' || !isPrimaryContact(event) || !(target instanceof Element)) return;
      const button = target.closest('button');
      if (!button || button === grip) return;
      // Pen buttons follow hit-testing all the way to release; only the grip owns a drag.
      if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
      event.preventDefault();
    });
    bar.addEventListener('click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      const pointerClick = event.detail > 0 || (event instanceof PointerEvent && event.pointerType !== '');
      if (pointerClick && button && button !== grip) surface.focus({ preventScroll: true });
    });
  }

  grip.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const offset = KEY_OFFSETS.get(event.code);
    if (!offset) return;
    event.preventDefault();
    finishDrag(false);
    moveTo(toolbar.offsetLeft + offset.x, toolbar.offsetTop + offset.y);
    save();
  });

  toggle.addEventListener('click', () => {
    finishDrag(false);
    state.collapsed = !state.collapsed;
    syncCollapsed();
    save();
  });
  syncCollapsed();
  const observer = new ResizeObserver(() => place());
  observer.observe(area);
  observer.observe(toolbar);
  observer.observe(view);
}
