const EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'gotpointercapture',
  'lostpointercapture', 'mousedown', 'mousemove', 'mouseup', 'click', 'auxclick'] as const;

let overlay: HTMLElement | null = null;
let overlayTrace: ReturnType<typeof observeInput> | null = null;

function targetDesc(target: EventTarget | null): string {
  if (!(target instanceof Element)) return '?';
  const name = target.id ? `#${target.id}` : target.classList[0] ? `.${target.classList[0]}` : '';
  return target.localName + name;
}

function remember(lines: string[], text: string, limit: number): void {
  lines.push(text);
  if (lines.length > limit) lines.shift();
}

export function logInput(text: string): void {
  overlayTrace?.decision(text);
}

/** Global within this window. Moves and editor decisions cannot displace contact transitions. */
export function observeInput(
  output: HTMLElement,
  { surface, onTransition }: { surface?: HTMLElement; onTransition?: (text: string) => void } = {},
) {
  const transitions: string[] = [];
  const decisions: string[] = [];
  let pointerMove = '';
  let mouseMove = '';
  let minPressure = Infinity;
  let maxPressure = 0;
  let frame: number | null = null;

  function render(): void {
    frame = null;
    output.textContent = [
      'Último movimiento de puntero y ratón:',
      pointerMove || '—',
      mouseMove || '—',
      `Presión positiva observada: ${maxPressure ? `${minPressure.toFixed(3)}–${maxPressure.toFixed(3)}` : '—'}`,
      'Contacto, liberación, cancelación, captura y clic:',
      ...(transitions.length ? transitions : ['—']),
      ...decisions,
    ].join('\n');
  }

  function refresh(): void {
    frame ??= window.requestAnimationFrame(render);
  }

  const listener: EventListener = (input) => {
    const event = input as MouseEvent;
    const pointer = event instanceof PointerEvent ? event : null;
    let details = '';
    if (pointer) {
      if (pointer.pressure > 0) {
        minPressure = Math.min(minPressure, pointer.pressure);
        maxPressure = Math.max(maxPressure, pointer.pressure);
      }
      let coalesced = 'n/a';
      try {
        coalesced = String(pointer.getCoalescedEvents?.().length ?? 'n/a');
      } catch {
        coalesced = 'throw';
      }
      const captured = surface?.hasPointerCapture(pointer.pointerId) ? 'Y' : 'N';
      details = ` ${pointer.pointerType || '(sin tipo)'} #${pointer.pointerId}` +
        ` p${pointer.pressure.toFixed(3)} co=${coalesced} cap=${captured}`;
    }
    const text = `${Math.round(event.timeStamp)}ms ${event.type}${details}` +
      ` b${event.button}/${event.buttons} (${Math.round(event.clientX)},${Math.round(event.clientY)})` +
      ` trusted=${event.isTrusted ? 'Y' : 'N'} tgt=${targetDesc(event.target)}`;

    if (event.type === 'pointermove') pointerMove = text;
    else if (event.type === 'mousemove') mouseMove = text;
    else {
      remember(transitions, text, 20);
      onTransition?.(text);
    }
    refresh();
  };

  // Read before the editor can consume the event; never alter dispatch or capture.
  for (const type of EVENTS) window.addEventListener(type, listener, { capture: true, passive: true });
  render();
  return {
    decision(text: string) {
      remember(decisions, `>> ${text}`, 4);
      refresh();
    },
    clear() {
      transitions.length = decisions.length = 0;
      pointerMove = mouseMove = '';
      minPressure = Infinity;
      maxPressure = 0;
      refresh();
    },
    stop() {
      for (const type of EVENTS) window.removeEventListener(type, listener, true);
      if (frame !== null) window.cancelAnimationFrame(frame);
    },
  };
}

export function enableInputDebug(surface: HTMLElement): void {
  if (overlayTrace) return;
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
  overlay = box;
  overlayTrace = observeInput(body, { surface });
}

export function toggleInputDebug(surface: HTMLElement): void {
  if (!overlayTrace) {
    enableInputDebug(surface);
    return;
  }
  overlayTrace.stop();
  overlay?.remove();
  overlay = overlayTrace = null;
}
