import { Notice } from 'obsidian';
import type { SharedDocumentHandle } from '../application/document-store';

/**
 * Explain why a document is read-only and, when a snapshot was recovered, let the user accept
 * it explicitly. Nothing is written back before that confirmation, so a damaged file stays
 * intact for inspection.
 */
export function notifyReadonlyDocument(
  handle: SharedDocumentHandle,
  onConfirm?: () => void,
): void {
  const info = handle.getRecovery();
  if (!info) {
    new Notice(
      `Caelestia Ink no pudo leer «${handle.getPath()}». El archivo no se sobrescribirá.`,
      0,
    );
    return;
  }
  const notice = new Notice(
    `Caelestia Ink recuperó la última versión válida de «${handle.getPath()}» ` +
    `(${info.strokeCount} trazos). No se escribirá hasta que lo confirmes.`,
    0,
  );
  const noticeEl = (notice as unknown as { noticeEl?: HTMLElement }).noticeEl;
  if (!noticeEl) return;
  const button = noticeEl.createEl('button', { text: 'Guardar versión recuperada' });
  button.addEventListener('click', () => {
    handle.confirmRecovery();
    onConfirm?.();
    if (typeof notice.hide === 'function') notice.hide();
  });
}
