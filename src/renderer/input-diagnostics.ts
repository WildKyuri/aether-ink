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
let output: HTMLElement | null = null;
const lines: string[] = [];
let host: HTMLElement | null = null;

function targetDesc(target: EventTarget | null): string {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return '?';
  const cls = typeof el.className === 'string' && el.className.trim()
    ? '.' + el.className.trim().split(/\s+/)[0]
    : '';
  return el.tagName.toLowerCase() + cls;
}

function add(text: string): void {
  lines.push(text);
  if (lines.length > MAX_LINES) lines.shift();
  if (output) output.textContent = lines.join('\n');
}

/** Append a decision line from inside the real handlers. Never collapsed, so it stays visible. */
export function logInput(text: string): void {
  if (enabled) add('>> ' + text);
}

/** Raw pointer event, with every field the stroke pipeline uses. */
function logPointer(event: PointerEvent): void {
  let coalesced = '?';
  try {
    coalesced = String(event.getCoalescedEvents?.().length ?? 'n/a');
  } catch (error) {
    coalesced = 'throw';
    logInput(`getCoalescedEvents lanzó ${String(error)}`);
  }
  const captured = host?.hasPointerCapture?.(event.pointerId) ? 'Y' : 'N';
  const text = `${event.type} ${event.pointerType || '(sin tipo)'} #${event.pointerId} ` +
    `b${event.button}/${event.buttons} p${event.pressure.toFixed(2)} ` +
    `(${Math.round(event.clientX)},${Math.round(event.clientY)}) ` +
    `co=${coalesced} cap=${captured} tgt=${targetDesc(event.target)}`;
  if (event.type !== 'pointermove' || lines.at(-1) !== text) add(text);
}

const listener: EventListener = (event) => logPointer(event as PointerEvent);

function frame(): HTMLElement {
  const box = document.createElement('div');
  box.className = 'input-debug';
  const title = document.createElement('div');
  title.className = 'input-debug-title';
  title.textContent = 'Entrada: Ctrl+Shift+D para cerrar';
  box.appendChild(title);
  const body = document.createElement('pre');
  body.className = 'input-debug-body';
  output = body;
  box.appendChild(body);
  document.body.appendChild(box);
  return box;
}

/** Attach the raw listener and show the overlay. `surface` is the element that captures strokes. */
export function enableInputDebug(surface: HTMLElement): void {
  if (enabled) return;
  host = surface;
  overlay = frame();
  enabled = true;
  // Window capture runs before the editor's document listeners can consume a gesture.
  for (const type of EVENTS) window.addEventListener(type, listener, true);
  add('esperando eventos de puntero…');
}

export function toggleInputDebug(surface: HTMLElement): void {
  if (!enabled) {
    enableInputDebug(surface);
    return;
  }
  for (const type of EVENTS) window.removeEventListener(type, listener, true);
  overlay?.remove();
  overlay = output = host = null;
  lines.length = 0;
  enabled = false;
}
