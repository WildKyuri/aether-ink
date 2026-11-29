import { describe, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import {
  ConversionHistory,
  type ConversionHistoryRecord,
} from '../src/infrastructure/recognition/conversion-history';

function positionToOffset(text: string, pos: { line: number; ch: number }): number {
  const lines = text.split('\n');
  let offset = 0;
  for (let line = 0; line < pos.line; line++) offset += (lines[line]?.length ?? 0) + 1;
  return offset + pos.ch;
}

function environment(path = 'Clases/Destino.md', initial = '# Nota') {
  const file = Object.assign(new TFile(), { path, extension: 'md', basename: 'Destino' });
  const files = new Map<string, TFile>([[path, file]]);
  const contents = new Map<string, string>([[path, initial]]);
  const vault = {
    getAbstractFileByPath: vi.fn((value: string) => files.get(value) ?? null),
    process: vi.fn(async (target: TFile, update: (current: string) => string) => {
      const next = update(contents.get(target.path) ?? '');
      contents.set(target.path, next);
      return next;
    }),
  };
  const workspace = {
    activeEditor: null as any,
    iterateAllLeaves: vi.fn(),
  };
  return { app: { vault, workspace } as any, vault, workspace, files, contents, file };
}

async function addOperation(
  history: ConversionHistory,
  contents: Map<string, string>,
  notePath: string,
  markdown: string,
  fingerprint: string,
): Promise<ConversionHistoryRecord> {
  const current = contents.get(notePath) ?? '';
  const draft = await history.createDraft(notePath, markdown, fingerprint);
  const operation = history.buildInsertion(current, draft);
  contents.set(notePath, current + operation.insertedText);
  await history.record(operation);
  return operation;
}

describe('ConversionHistory', () => {
  it('undoes and redoes an exact conversion in a closed note through vault.process', async () => {
    const env = environment();
    const persist = vi.fn(async () => undefined);
    const history = new ConversionHistory(env.app, null, persist);
    const operation = await addOperation(history, env.contents, env.file.path, '$$x^2$$', 'snapshot-a');

    await history.undo();
    expect(env.contents.get(env.file.path)).toContain(`caelestia-conversion:undone:${operation.id}`);
    expect(env.contents.get(env.file.path)).not.toContain('$$x^2$$');
    expect(history.canRedo()).toBe(true);

    await history.redo();
    expect(env.contents.get(env.file.path)).toContain('$$x^2$$');
    expect(env.contents.get(env.file.path)).toContain('<!-- caelestia-ocr:snapshot-a -->');
    expect(history.canRedo()).toBe(false);
    expect(env.vault.process).toHaveBeenCalledTimes(2);
  });

  it('embeds Cornell markers without adding standalone body blocks', async () => {
    const env = environment();
    const history = new ConversionHistory(env.app, null, vi.fn(async () => undefined));
    const markdown = [
      '> [!title] Tema',
      '',
      '> [!cue] Clave',
      '',
      'Desarrollo',
      '',
      '> [!summary] Resumen',
      '> Síntesis',
    ].join('\n');
    const draft = await history.createDraft(
      env.file.path,
      markdown,
      'snapshot-cornell',
      { embedMarkers: true },
    );
    const operation = history.buildInsertion(env.contents.get(env.file.path) ?? '', draft);

    expect(operation.insertedText).toMatch(
      /> \[!cue\] Clave\n> <!-- caelestia-conversion:start:/,
    );
    expect(operation.insertedText).toContain('> <!-- caelestia-ocr:snapshot-cornell -->');
    expect(operation.insertedText).toContain('> <!-- caelestia-conversion:end:');
    expect(operation.insertedText).not.toMatch(/\n<!-- caelestia-(?:ocr|conversion):/);
  });

  it('uses the exact open editor and preserves unrelated later edits', async () => {
    const env = environment();
    let editorText = '# Nota';
    const editor = {
      getValue: () => editorText,
      replaceRange: vi.fn((replacement: string, from: any, to?: any) => {
        const start = positionToOffset(editorText, from);
        const end = to ? positionToOffset(editorText, to) : start;
        editorText = editorText.slice(0, start) + replacement + editorText.slice(end);
      }),
    };
    env.workspace.activeEditor = { file: env.file, editor };
    const history = new ConversionHistory(env.app, null, vi.fn(async () => undefined));
    const draft = await history.createDraft(env.file.path, 'Reconocido', 'snapshot-open');
    const operation = history.buildInsertion(editorText, draft);
    editorText += operation.insertedText;
    await history.record(operation);
    editorText += '\nEdición posterior del usuario';

    await history.undo();
    expect(editorText).not.toContain('Reconocido');
    expect(editorText).toContain('Edición posterior del usuario');
    await history.redo();
    expect(editorText).toContain('Reconocido');
    expect(editorText).toContain('Edición posterior del usuario');
    expect(env.vault.process).not.toHaveBeenCalled();
  });

  it('undoes consecutive conversions in reverse order and redoes them in original order', async () => {
    const env = environment();
    const history = new ConversionHistory(env.app, null, vi.fn(async () => undefined));
    await addOperation(history, env.contents, env.file.path, 'Primera', 'snapshot-1');
    await addOperation(history, env.contents, env.file.path, 'Segunda', 'snapshot-2');

    await history.undo();
    expect(env.contents.get(env.file.path)).toContain('Primera');
    expect(env.contents.get(env.file.path)).not.toContain('Segunda');
    await history.undo();
    expect(env.contents.get(env.file.path)).not.toContain('Primera');

    await history.redo();
    expect(env.contents.get(env.file.path)).toContain('Primera');
    expect(env.contents.get(env.file.path)).not.toContain('Segunda');
    await history.redo();
    expect(env.contents.get(env.file.path)).toContain('Segunda');
  });

  it('keeps one ordered history across conversions inserted into different notes', async () => {
    const env = environment();
    const otherPath = 'Clases/Otra.md';
    const other = Object.assign(new TFile(), { path: otherPath, extension: 'md', basename: 'Otra' });
    env.files.set(otherPath, other);
    env.contents.set(otherPath, '# Otra');
    const history = new ConversionHistory(env.app, null, vi.fn(async () => undefined));
    await addOperation(history, env.contents, env.file.path, 'Primera nota', 'snapshot-a');
    await addOperation(history, env.contents, otherPath, 'Segunda nota', 'snapshot-b');

    await history.undo();
    expect(env.contents.get(otherPath)).not.toContain('Segunda nota');
    expect(env.contents.get(env.file.path)).toContain('Primera nota');
    await history.undo();
    expect(env.contents.get(env.file.path)).not.toContain('Primera nota');

    await history.redo();
    await history.redo();
    expect(env.contents.get(env.file.path)).toContain('Primera nota');
    expect(env.contents.get(otherPath)).toContain('Segunda nota');
  });

  it('discards only the redo branch when a new conversion follows an undo', async () => {
    const env = environment();
    const history = new ConversionHistory(env.app, null, vi.fn(async () => undefined));
    await addOperation(history, env.contents, env.file.path, 'Primera', 'snapshot-1');
    const discarded = await addOperation(history, env.contents, env.file.path, 'Segunda', 'snapshot-2');
    await history.undo();
    await addOperation(history, env.contents, env.file.path, 'Alternativa', 'snapshot-3');

    expect(history.canRedo()).toBe(false);
    expect(history.serialize().records.some((record) => record.id === discarded.id)).toBe(false);
    await history.undo();
    expect(env.contents.get(env.file.path)).toContain('Primera');
    expect(env.contents.get(env.file.path)).not.toContain('Alternativa');
  });

  it('refuses to undo when converted content was edited', async () => {
    const env = environment();
    const history = new ConversionHistory(env.app, null, vi.fn(async () => undefined));
    await addOperation(history, env.contents, env.file.path, 'Texto reconocido', 'snapshot-edit');
    env.contents.set(
      env.file.path,
      (env.contents.get(env.file.path) ?? '').replace('Texto reconocido', 'Texto corregido'),
    );

    await expect(history.undo()).rejects.toThrow('contenido convertido fue modificado');
    expect(env.contents.get(env.file.path)).toContain('Texto corregido');
    expect(history.canUndo()).toBe(true);
  });

  it('refuses ambiguous duplicate blocks instead of deleting either one', async () => {
    const env = environment();
    const history = new ConversionHistory(env.app, null, vi.fn(async () => undefined));
    const operation = await addOperation(history, env.contents, env.file.path, 'Único', 'snapshot-u');
    env.contents.set(env.file.path, (env.contents.get(env.file.path) ?? '') + operation.insertedText);

    await expect(history.undo()).rejects.toThrow('ambigua');
    expect(env.contents.get(env.file.path)?.match(/Único/g)).toHaveLength(2);
  });

  it('tracks a renamed destination and rejects a deleted destination', async () => {
    const env = environment();
    const persist = vi.fn(async () => undefined);
    const history = new ConversionHistory(env.app, null, persist);
    await addOperation(history, env.contents, env.file.path, 'Mover', 'snapshot-move');
    const renamed = 'Archivo/Movida.md';
    env.files.delete(env.file.path);
    env.contents.set(renamed, env.contents.get(env.file.path) ?? '');
    env.contents.delete(env.file.path);
    env.file.path = renamed;
    env.files.set(renamed, env.file);
    await history.noteRenamed('Clases/Destino.md', renamed);
    expect(persist).toHaveBeenCalledTimes(2);

    await expect(history.undo()).resolves.toMatchObject({ notePath: renamed });
    env.files.delete(renamed);
    await expect(history.redo()).rejects.toThrow('no existe');
  });

  it('restores undo and redo state after restart without storing a whole note', async () => {
    const env = environment();
    const first = new ConversionHistory(env.app, null, vi.fn(async () => undefined));
    await addOperation(first, env.contents, env.file.path, 'Persistente', 'snapshot-p');
    await first.undo();
    const serialized = first.serialize();

    expect(JSON.stringify(serialized)).not.toContain('# Nota');
    const restored = new ConversionHistory(env.app, serialized, vi.fn(async () => undefined));
    expect(restored.canRedo()).toBe(true);
    await restored.redo();
    expect(env.contents.get(env.file.path)).toContain('Persistente');
  });

  it('restores an applied operation after restart and can still undo it', async () => {
    const env = environment();
    const first = new ConversionHistory(env.app, null, vi.fn(async () => undefined));
    await addOperation(first, env.contents, env.file.path, 'Aplicada', 'snapshot-applied');

    const restored = new ConversionHistory(env.app, first.serialize(), vi.fn(async () => undefined));

    expect(restored.canUndo()).toBe(true);
    await restored.undo();
    expect(env.contents.get(env.file.path)).not.toContain('Aplicada');
  });

  it('keeps only the newest fifty operations', async () => {
    const env = environment();
    const history = new ConversionHistory(env.app, null, vi.fn(async () => undefined));
    const ids: string[] = [];
    for (let index = 0; index < 51; index++) {
      const operation = await addOperation(
        history,
        env.contents,
        env.file.path,
        `Conversión ${index}`,
        `snapshot-${index}`,
      );
      ids.push(operation.id);
    }

    const serialized = history.serialize();
    expect(serialized.records).toHaveLength(50);
    expect(serialized.records.some((record) => record.id === ids[0])).toBe(false);
    expect(serialized.records.some((record) => record.id === ids[50])).toBe(true);
  });

  it('rejects an insertion larger than the bounded persistent history', async () => {
    const env = environment();
    const history = new ConversionHistory(env.app, null, vi.fn(async () => undefined));

    await expect(history.createDraft(env.file.path, 'x'.repeat(1_100_000), 'large'))
      .rejects.toThrow('excede el tamaño');
    expect(history.canUndo()).toBe(false);
  });
});
