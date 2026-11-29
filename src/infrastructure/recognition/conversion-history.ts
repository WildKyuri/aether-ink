import { App, TFile } from 'obsidian';
import type { Editor } from 'obsidian';

const HISTORY_VERSION = 1;
const MAX_OPERATIONS = 50;
const MAX_STORED_BYTES = 5_000_000;
const MAX_INSERTION_BYTES = 1_100_000;

function utf8Size(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export interface ConversionHistoryRecord {
  readonly id: string;
  notePath: string;
  readonly snapshotFingerprint: string;
  readonly contentDigest: string;
  readonly insertedText: string;
  readonly tombstoneText: string;
  readonly insertionOffset: number;
  readonly createdAt: number;
  state: 'applied' | 'undone';
}

export interface SerializedConversionHistory {
  readonly version: 1;
  readonly records: readonly ConversionHistoryRecord[];
  readonly undoOrder: readonly string[];
  readonly redoOrder: readonly string[];
}

export interface ConversionInsertionDraft {
  readonly id: string;
  readonly notePath: string;
  readonly markdown: string;
  readonly snapshotFingerprint: string;
  readonly contentDigest: string;
  readonly createdAt: number;
  /** Cornell notes keep the markers inside existing blocks so they add no empty grid rows. */
  readonly embedMarkers?: boolean;
}

function offsetToPos(text: string, offset: number): { line: number; ch: number } {
  const before = text.slice(0, offset);
  const lines = before.split('\n');
  return { line: lines.length - 1, ch: lines[lines.length - 1]?.length ?? 0 };
}

function uniqueOffset(text: string, expected: string): number {
  const first = text.indexOf(expected);
  if (first < 0) return -1;
  return text.indexOf(expected, first + expected.length) < 0 ? first : -2;
}

async function sha256(text: string): Promise<string> {
  const cryptoApi = activeWindow.crypto;
  if (!cryptoApi?.subtle) throw new Error('SHA-256 no está disponible en este entorno.');
  const digest = await cryptoApi.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function operationId(): string {
  const cryptoApi = activeWindow.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID().replace(/-/g, '');
  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Cornell Notes Pro treats a standalone HTML comment as a `body` block, which adds an empty
 * grid row with a divider segment. The markers are therefore embedded inside existing blocks:
 * the start delimiter goes into the first cue callout, and the OCR/end delimiters continue the
 * last block. Cue text has no length limit, unlike the title.
 */
function embedCornellMarkers(markdown: string, start: string, ocr: string, end: string): string {
  const lines = markdown.split('\n');
  const cueIndex = lines.findIndex((line) => /^>\s*\[!cue\]/i.test(line));
  let startPlaced = false;
  if (cueIndex >= 0) {
    lines.splice(cueIndex + 1, 0, `> ${start}`);
    startPlaced = true;
  }
  const trailing = [startPlaced ? '' : start, ocr, end].filter((marker) => marker.length > 0);
  let last = lines.length - 1;
  while (last >= 0 && lines[last].trim() === '') last--;
  if (last < 0) return trailing.join('\n');
  const insideCallout = /^>/.test(lines[last]);
  lines.splice(last + 1, 0, ...trailing.map((marker) => insideCallout ? `> ${marker}` : marker));
  return lines.join('\n');
}

function validRecord(value: unknown): value is ConversionHistoryRecord {
  if (!isRecord(value)) return false;
  return typeof value.id === 'string' && /^[a-f0-9]{32}$/.test(value.id) &&
    typeof value.notePath === 'string' && value.notePath.toLowerCase().endsWith('.md') &&
    typeof value.snapshotFingerprint === 'string' &&
    typeof value.contentDigest === 'string' && /^[a-f0-9]{64}$/.test(value.contentDigest) &&
    typeof value.insertedText === 'string' && utf8Size(value.insertedText) <= MAX_INSERTION_BYTES &&
    typeof value.tombstoneText === 'string' && value.tombstoneText.length < 500 &&
    typeof value.insertionOffset === 'number' && Number.isInteger(value.insertionOffset) &&
    value.insertionOffset >= 0 &&
    typeof value.createdAt === 'number' && Number.isFinite(value.createdAt) &&
    (value.state === 'applied' || value.state === 'undone');
}

export class ConversionHistory {
  private records = new Map<string, ConversionHistoryRecord>();
  private undoOrder: string[] = [];
  private redoOrder: string[] = [];

  constructor(
    private app: App,
    serialized: unknown,
    private persist: () => Promise<void>,
  ) {
    this.restore(serialized);
  }

  canUndo(): boolean {
    return this.undoOrder.length > 0;
  }

  canRedo(): boolean {
    return this.redoOrder.length > 0;
  }

  async createDraft(
    notePath: string,
    markdown: string,
    snapshotFingerprint: string,
    options: { embedMarkers?: boolean } = {},
  ): Promise<ConversionInsertionDraft> {
    const clean = markdown.trim();
    if (!clean) throw new Error('El reconocimiento no contiene Markdown para insertar.');
    if (utf8Size(clean) > MAX_INSERTION_BYTES - 1_000) {
      throw new Error('La conversión excede el tamaño permitido para el historial.');
    }
    return {
      id: operationId(),
      notePath,
      markdown: clean,
      snapshotFingerprint,
      contentDigest: await sha256(clean),
      createdAt: Date.now(),
      embedMarkers: options.embedMarkers === true,
    };
  }

  buildInsertion(current: string, draft: ConversionInsertionDraft): ConversionHistoryRecord {
    const snapshotMarker = draft.snapshotFingerprint
      ? `<!-- caelestia-ocr:${draft.snapshotFingerprint} -->`
      : '';
    if (snapshotMarker && current.includes(snapshotMarker)) {
      throw new Error('Este resultado ya fue insertado en la nota destino.');
    }
    const prefix = current.length === 0
      ? ''
      : current.endsWith('\n\n')
        ? ''
        : current.endsWith('\n')
          ? '\n'
          : '\n\n';
    const start = `<!-- caelestia-conversion:start:${draft.id}:${draft.contentDigest} -->`;
    const end = `<!-- caelestia-conversion:end:${draft.id} -->`;
    const insertedText = draft.embedMarkers
      ? `${prefix}${embedCornellMarkers(draft.markdown, start, snapshotMarker, end)}\n`
      : `${prefix}${start}\n${draft.markdown}${snapshotMarker ? `\n\n${snapshotMarker}` : ''}\n${end}\n`;
    const tombstoneText = `${prefix}<!-- caelestia-conversion:undone:${draft.id} -->\n`;
    return {
      id: draft.id,
      notePath: draft.notePath,
      snapshotFingerprint: draft.snapshotFingerprint,
      contentDigest: draft.contentDigest,
      insertedText,
      tombstoneText,
      insertionOffset: current.length,
      createdAt: draft.createdAt,
      state: 'applied',
    };
  }

  async record(operation: ConversionHistoryRecord): Promise<void> {
    if (this.records.has(operation.id)) throw new Error('La conversión ya existe en el historial.');
    for (const id of this.redoOrder) this.records.delete(id);
    this.records.set(operation.id, operation);
    this.undoOrder.push(operation.id);
    this.redoOrder = [];
    this.trim();
    await this.persist();
  }

  async undo(): Promise<ConversionHistoryRecord> {
    const id = this.undoOrder[this.undoOrder.length - 1];
    const operation = id ? this.records.get(id) : null;
    if (!operation || operation.state !== 'applied') {
      throw new Error('No hay conversiones de Blackboard para deshacer.');
    }
    await this.replaceExact(operation, operation.insertedText, operation.tombstoneText, 'deshacer');
    operation.state = 'undone';
    this.undoOrder.pop();
    this.redoOrder.push(operation.id);
    await this.persist();
    return operation;
  }

  async redo(): Promise<ConversionHistoryRecord> {
    const id = this.redoOrder[this.redoOrder.length - 1];
    const operation = id ? this.records.get(id) : null;
    if (!operation || operation.state !== 'undone') {
      throw new Error('No hay conversiones de Blackboard para rehacer.');
    }
    await this.replaceExact(operation, operation.tombstoneText, operation.insertedText, 'rehacer');
    operation.state = 'applied';
    this.redoOrder.pop();
    this.undoOrder.push(operation.id);
    await this.persist();
    return operation;
  }

  async noteRenamed(oldPath: string, newPath: string): Promise<void> {
    let changed = false;
    for (const operation of this.records.values()) {
      if (operation.notePath !== oldPath) continue;
      operation.notePath = newPath;
      changed = true;
    }
    if (changed) await this.persist();
  }

  serialize(): SerializedConversionHistory {
    return {
      version: HISTORY_VERSION,
      records: Array.from(this.records.values()).map((record) => ({ ...record })),
      undoOrder: [...this.undoOrder],
      redoOrder: [...this.redoOrder],
    };
  }

  private restore(serialized: unknown): void {
    if (!isRecord(serialized) || serialized.version !== HISTORY_VERSION ||
        !Array.isArray(serialized.records) ||
        !Array.isArray(serialized.undoOrder) ||
        !Array.isArray(serialized.redoOrder)) return;
    for (const raw of serialized.records.slice(-MAX_OPERATIONS)) {
      if (!validRecord(raw)) continue;
      this.records.set(raw.id, { ...raw });
    }
    this.undoOrder = serialized.undoOrder
      .filter((id): id is string =>
        typeof id === 'string' && this.records.get(id)?.state === 'applied')
      .filter((id, index, all) => all.indexOf(id) === index);
    this.redoOrder = serialized.redoOrder
      .filter((id): id is string =>
        typeof id === 'string' && this.records.get(id)?.state === 'undone' &&
        !this.undoOrder.includes(id))
      .filter((id, index, all) => all.indexOf(id) === index);
    this.trim();
  }

  private trim(): void {
    const ordered = Array.from(this.records.values()).sort((a, b) => a.createdAt - b.createdAt);
    let bytes = ordered.reduce((sum, record) =>
      sum + utf8Size(record.insertedText) + utf8Size(record.tombstoneText), 0);
    while (ordered.length > MAX_OPERATIONS || bytes > MAX_STORED_BYTES) {
      const removed = ordered.shift();
      if (!removed) break;
      bytes -= utf8Size(removed.insertedText) + utf8Size(removed.tombstoneText);
      this.records.delete(removed.id);
      this.undoOrder = this.undoOrder.filter((id) => id !== removed.id);
      this.redoOrder = this.redoOrder.filter((id) => id !== removed.id);
    }
  }

  private editorFor(notePath: string): Editor | null {
    const active = this.app.workspace.activeEditor;
    if (active?.file?.path === notePath && active.editor) return active.editor;
    let found: Editor | null = null;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (found) return;
      const view = leaf.view as unknown as { file?: TFile | null; editor?: Editor };
      if (view.file?.path === notePath && view.editor) found = view.editor;
    });
    return found;
  }

  private async replaceExact(
    operation: ConversionHistoryRecord,
    expected: string,
    replacement: string,
    action: string,
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(operation.notePath);
    if (!(file instanceof TFile) || file.extension !== 'md') {
      throw new Error(`No se puede ${action}: la nota destino no existe (${operation.notePath}).`);
    }
    const editor = this.editorFor(operation.notePath);
    if (editor) {
      const current = editor.getValue();
      const offset = uniqueOffset(current, expected);
      if (offset < 0) throw this.conflictError(action, offset);
      editor.replaceRange(
        replacement,
        offsetToPos(current, offset),
        offsetToPos(current, offset + expected.length),
      );
      return;
    }
    await this.app.vault.process(file, (current) => {
      const offset = uniqueOffset(current, expected);
      if (offset < 0) throw this.conflictError(action, offset);
      return current.slice(0, offset) + replacement + current.slice(offset + expected.length);
    });
  }

  private conflictError(action: string, offset: number): Error {
    return new Error(
      offset === -2
        ? `No se puede ${action}: la operación aparece más de una vez y es ambigua.`
        : `No se puede ${action}: el contenido convertido fue modificado o sus marcadores ya no coinciden.`,
    );
  }
}
