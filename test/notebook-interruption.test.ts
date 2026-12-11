import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Library } from '../src/main/library';
import { NotebookService } from '../src/main/notebook-service';
import { FsRecoveryStore } from '../src/main/fs-recovery-store';

let sandbox: string;
let worker: string;

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'aether-interruption-'));
  worker = join(sandbox, 'worker.cjs');
  await build({
    entryPoints: [fileURLToPath(new URL('fixtures/notebook-interruption.ts', import.meta.url))],
    outfile: worker, bundle: true, platform: 'node', format: 'cjs',
  });
});

afterAll(() => rm(sandbox, { recursive: true, force: true }));

async function service(root: string) {
  const library = new Library(join(root, 'drawings'), join(root, 'trash'), join(root, 'index.json'));
  await library.init();
  const recovery = new FsRecoveryStore(join(root, 'recovery'));
  return { library, notes: new NotebookService(library, recovery), recovery };
}

async function crash(...args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    execFile(process.execPath, [worker, ...args], { timeout: 4000 }, (error, _stdout, stderr) => {
      if (error?.signal === 'SIGKILL') resolve();
      else reject(new Error(`El hijo no llegó al punto de interrupción: ${stderr || error || 'código 0'}`));
    });
  });
}

describe('notebook updates interrupted by SIGKILL', () => {
  it.each(['before:1', 'after:1', 'after:2'])('completes a move interrupted at %s on reopen', async (checkpoint) => {
    const root = await mkdtemp(join(sandbox, 'move-'));
    const { library, notes, recovery } = await service(root);
    const from = await library.createNotebook('Origen');
    const to = await library.createNotebook('Destino');
    const page = await notes.addPage(from.id, { name: 'Transferida' });
    const neighbor = await notes.addPage(to.id, { name: 'Intacta' });
    const oldPath = notes.pagePath(from.id, page.id);
    const bytes = await readFile(oldPath, 'utf8');
    const neighborBytes = await readFile(notes.pagePath(to.id, neighbor.id), 'utf8');
    await recovery.save(oldPath, bytes);
    await crash(root, 'move', checkpoint, from.id, page.id, to.id);
    const reopened = await service(root);
    await reopened.notes.recoverPendingMove();
    expect((await reopened.notes.open(from.id)).pages).toEqual([]);
    expect((await reopened.notes.open(to.id)).pages.map(({ id }) => id)).toEqual([page.id, neighbor.id]);
    expect(await readFile(notes.pagePath(to.id, page.id), 'utf8')).toBe(bytes);
    expect(await readFile(notes.pagePath(to.id, neighbor.id), 'utf8')).toBe(neighborBytes);
    expect((await reopened.recovery.load(notes.pagePath(to.id, page.id)))?.content).toBe(bytes);
    await expect(access(oldPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await reopened.notes.recoverPendingMove();
  });

  it.each(['before:1', 'after:1'])('keeps a deleted page recoverable after a stop at %s', async (checkpoint) => {
    const root = await mkdtemp(join(sandbox, 'trash-'));
    const { library, notes } = await service(root);
    const book = await library.createNotebook('Papelera');
    const page = await notes.addPage(book.id, { name: 'Recuperar' });
    const path = notes.pagePath(book.id, page.id);
    const bytes = await readFile(path, 'utf8');
    await crash(root, 'delete', checkpoint, book.id, page.id);
    let reopened = await service(root);
    if (checkpoint === 'before:1') {
      expect(await readFile(path, 'utf8')).toBe(bytes);
      await reopened.notes.deletePage(book.id, page.id);
    }
    expect(await reopened.notes.deletedPages(book.id)).toEqual([{ id: page.id, name: page.name }]);
    await crash(root, 'restore', 'before:1', book.id, page.id);
    reopened = await service(root);
    expect(await reopened.notes.restorePage(book.id, page.id)).toMatchObject({ id: page.id, position: 0, available: true });
    expect(await readFile(path, 'utf8')).toBe(bytes);
    expect(await reopened.notes.deletedPages(book.id)).toEqual([]);
  });
});
