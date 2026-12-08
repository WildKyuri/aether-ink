/**
 * Temporary input diagnostics overlay (AETHER_INPUT_DEBUG=1 or Ctrl+Shift+D). It logs every
 * pointer event the window receives, and every reason the stroke pipeline rejects one, so a
 * stylus that does not write can be classified as "the event never arrived", "it arrived but a
 * filter dropped it" or "the engine got it and produced no stroke". Not loaded by behaviour:
 * with the flag off, all it costs is an empty listener list and one boolean check per log call.
 */

const EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'gotpointercapture',
  'lostpointercapture'] as const;
const MAX_LINES = 16;

let enabled = false;
let overlay: HTMLElement | null = null;
let lines: string[] = [];
let host: HTMLElement | null = null;
let listener: ((event: Event) => void) | null = null;
const seen = new Set<string>();

export function inputDebugEnabled(): boolean {
  return enabled;
}

function targetDesc(target: EventTarget | null): string {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return '?';
  const cls = typeof el.className === 'string' && el.className.trim()
    ? '.' + el.className.trim().split(/\s+/)[0]
    : '';
  return el.tagName.toLowerCase() + cls;
}

function flush(): void {
  if (overlay) overlay.textContent = lines.join('\n');
}

function add(text: string): void {
  lines.push(text);
  if (lines.length > MAX_LINES) lines.shift();
  flush();
}

/** Append a decision line from inside the real handlers. Never collapsed, so it stays visible. */
export function logInput(text: string): void {
  if (enabled) add('>> ' + text);
}

/** Raw pointer event, with every field the stroke pipeline uses. */
export function logPointer(kind: string, event: PointerEvent): void {
  if (!enabled) return;
  let coalesced = '?';
  try {
    coalesced = String(event.getCoalescedEvents?.().length ?? 'n/a');
  } catch (error) {
    coalesced = 'throw';
    logInput(`getCoalescedEvents lanzó ${String(error)}`);
  }
  const captured = host?.hasPointerCapture?.(event.pointerId) ? 'Y' : 'N';
  const key = `${kind}|${event.pointerId}`;
  const text = `${kind} ${event.pointerType || '(sin tipo)'} #${event.pointerId} ` +
    `b${event.button}/${event.buttons} p${event.pressure.toFixed(2)} ` +
    `(${Math.round(event.clientX)},${Math.round(event.clientY)}) ` +
    `co=${coalesced} cap=${captured} tgt=${targetDesc(event.target)}`;
  // pointermove floods the list; collapse identical, consecutive moves while keeping the last.
  if (kind === 'move' && lines[lines.length - 1]?.startsWith(text) && seen.has(key)) {
    lines[lines.length - 1] = text;
    flush();
    return;
  }
  seen.add(key);
  add(text);
}

function frame(): HTMLElement {
  const box = document.createElement('div');
  box.className = 'input-debug';
  const title = document.createElement('div');
  title.className = 'input-debug-title';
  title.textContent = 'Entrada: Ctrl+Shift+D para cerrar';
  box.appendChild(title);
  const body = document.createElement('pre');
  body.className = 'input-debug-body';
  box.appendChild(body);
  document.body.appendChild(box);
  return box;
}

/** Attach the raw listener and show the overlay. `surface` is the element that captures strokes. */
export function enableInputDebug(surface?: HTMLElement): boolean {
  if (enabled) return true;
  if (surface) host = surface;
  overlay = frame();
  lines = [];
  seen.clear();
  listener = (event) => {
    const pointer = event as PointerEvent;
    logPointer(pointer.type.replace('pointer', ''), pointer);
  };
  for (const type of EVENTS) document.addEventListener(type, listener, true);
  enabled = true;
  add('esperando eventos de puntero…');
  return true;
}

export function disableInputDebug(): void {
  if (!enabled) return;
  if (listener) for (const type of EVENTS) document.removeEventListener(type, listener, true);
  listener = null;
  overlay?.remove();
  overlay = null;
  lines = [];
  enabled = false;
}

export function toggleInputDebug(surface?: HTMLElement): boolean {
  return enabled ? (disableInputDebug(), false) : enableInputDebug(surface);
}
