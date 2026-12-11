import { describe, expect, it } from 'vitest';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDefaultFile, type BlackboardFile, type Stroke } from '../src/core/entities';
import { serialize } from '../src/core/file-format';
import { pageFileName, validateNotebookManifest } from '../src/core/notebook';
import { DocumentStore } from '../src/main/document-store';
import { FsDrawingRepository } from '../src/main/fs-repository';
import { Library } from '../src/main/library';
import { NotebookService } from '../src/main/notebook-service';

function pen(id: string): Stroke {
  return {
    id, tool: 'pen', color: '#ffffff', size: 2, opacity: 1,
    points: [[0, 0, 0.5], [10, 10, 0.5]], hasPressure: true, timestamp: 1,
  };
}

function drawing(strokes: Stroke[]): BlackboardFile {
  return {
    ...createDefaultFile(),
    strokes,
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

interface Sandbox {
  root: string;
  indexFile: string;
  drawings: string;
  library: Library;
  notebooks: NotebookService;
  dispose(): Promise<void>;
}

async function sandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), 'aether-notebook-'));
  const drawings = join(root, 'library', 'drawings');
  const trash = join(root, 'library', 'trash');
  const indexFile = join(root, 'library', 'index.json');
  const notebooksDir = join(root, 'library', 'notebooks');
  const library = new Library(drawings, trash, indexFile, notebooksDir);
  await library.init();
  return {
    root, indexFile, drawings, library,
    notebooks: new NotebookService(library),
    dispose: () => rm(root, { recursive: true, force: true }),
  };
}

describe('notebook manifest', () => {
  it('refuses duplicate page ids and a file name that does not match the id', () => {
    const page = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Página 1',
      fileName: '11111111-1111-4111-8111-111111111111.blackboard',
      createdAt: 1, updatedAt: 1,
    };
    const base = {
      version: 1, id: '22222222-2222-4222-8222-222222222222', name: 'Cuaderno',
      folderId: null, createdAt: 1, updatedAt: 1,
    };
    expect(validateNotebookManifest({ ...base, pages: [page, page] })).toBeNull();
    expect(validateNotebookManifest({ ...base, pages: [{ ...page, fileName: '../escape.blackboard' }] })).toBeNull();
    expect(validateNotebookManifest({ ...base, pages: [page] })?.pages).toHaveLength(1);
  });

  it('derives the page file from the page id', () => {
    expect(pageFileName('abc12345-def')).toBe('abc12345-def.blackboard');
  });
});

describe('library organization', () => {
  it('inserts across nonconsecutive siblings and restores manual interleaving after reopening', async () => {
    const box = await sandbox();
    try {
      const folder = await box.library.createFolder('Carpeta');
      const book = await box.library.createNotebook('Cuaderno');
      const first = await box.library.create('Pizarra A');
      const last = await box.library.create('Pizarra B');
      const child = await box.library.createFolder('Subcarpeta', folder.id);
      const nested = await box.library.createNotebook('Cuaderno hijo', folder.id);
      const nestedBoard = await box.library.create('Pizarra hija', folder.id);
      await box.library.place(last.id, folder.id, 'before');
      await box.library.place(first.id, book.id, 'after');
      await box.library.place(book.id, child.id, 'after');
      await expect(box.library.place(folder.id, child.id, 'inside')).rejects.toThrow(/descendencia/);
      const reopened = new Library(box.drawings, box.library.trashDir, box.indexFile, box.library.notebooksDir);
      await reopened.init();
      expect(reopened.orderedIds()).toEqual(box.library.orderedIds());
      expect(reopened.orderedIds().filter((id) => [last.id, folder.id, first.id].includes(id))).toEqual([last.id, folder.id, first.id]);
      expect(reopened.orderedIds().filter((id) => [child.id, book.id, nested.id, nestedBoard.id].includes(id)))
        .toEqual([child.id, book.id, nested.id, nestedBoard.id]);
      expect(reopened.notebook(book.id)?.folderId).toBe(folder.id);
      expect(reopened.notebook(nested.id)?.folderId).toBe(folder.id);
      expect(reopened.entry(nestedBoard.id)?.folderId).toBe(folder.id);
      expect(reopened.folder(child.id)?.parentId).toBe(folder.id);
    } finally {
      await box.dispose();
    }
  });

  it('upgrades a version 1 index without touching the boards', async () => {
    const box = await sandbox();
    try {
      const bytes = serialize(drawing([pen('a')]));
      await writeFile(join(box.drawings, 'Física.blackboard'), bytes);
      const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      await writeFile(box.indexFile, JSON.stringify({
        version: 1,
        documents: [{
          id, name: 'Física', fileName: 'Física.blackboard',
          createdAt: 10, updatedAt: 20,
        }],
      }));
      const reopened = new Library(
        box.drawings,
        join(box.root, 'library', 'trash'),
        box.indexFile,
        join(box.root, 'library', 'notebooks'),
      );
      await reopened.init();
      expect(reopened.list().map((entry) => entry.id)).toEqual([id]);
      expect(reopened.list()[0].folderId).toBeNull();
      const stored = JSON.parse(await readFile(box.indexFile, 'utf8')) as {
        version: number; folders: unknown[]; notebooks: unknown[];
      };
      expect(stored.version).toBe(2);
      expect(stored.folders).toEqual([]);
      expect(stored.notebooks).toEqual([]);
      expect(JSON.parse(await readFile(`${box.indexFile}.v1.bak`, 'utf8')).documents[0].id).toBe(id);
      expect(await readFile(join(box.drawings, 'Física.blackboard'), 'utf8')).toBe(bytes);
    } finally {
      await box.dispose();
    }
  });

  it('adopts an unindexed .blackboard instead of dropping it', async () => {
    const box = await sandbox();
    try {
      await writeFile(join(box.drawings, 'Suelta.blackboard'), serialize(drawing([])));
      const reopened = new Library(
        box.drawings,
        join(box.root, 'library', 'trash'),
        box.indexFile,
        join(box.root, 'library', 'notebooks'),
      );
      await reopened.init();
      expect(reopened.list().map((entry) => entry.name)).toEqual(['Suelta']);
    } finally {
      await box.dispose();
    }
  });

  it('reparents children when a folder is deleted, never deleting content', async () => {
    const box = await sandbox();
    try {
      const parent = await box.library.createFolder('Ciencias');
      const child = await box.library.createFolder('Física', parent.id);
      const board = await box.library.create('Energía');
      await box.library.move(board.id, 'board', child.id);
      const direct = await box.library.create('Directa');
      await box.library.move(direct.id, 'board', parent.id);
      await box.library.deleteFolder(parent.id);
      expect(box.library.folders().map((entry) => entry.id)).toEqual([child.id]);
      expect(box.library.folder(child.id)?.parentId).toBeNull();
      // Content inside a surviving subfolder keeps its folder; nothing is orphaned.
      expect(box.library.entry(board.id)?.folderId).toBe(child.id);
      expect(box.library.entry(direct.id)?.folderId).toBeNull();
      expect(await exists(box.library.pathOf(board.id))).toBe(true);
    } finally {
      await box.dispose();
    }
  });

  it('refuses a folder move into itself or its own descendant', async () => {
    const box = await sandbox();
    try {
      const parent = await box.library.createFolder('A');
      const child = await box.library.createFolder('B', parent.id);
      await expect(box.library.moveFolder(parent.id, parent.id)).rejects.toThrow(/sí misma/);
      await expect(box.library.moveFolder(parent.id, child.id)).rejects.toThrow(/descendencia/);
    } finally {
      await box.dispose();
    }
  });
});

describe('notebook pages', () => {
  it('keeps identity stable across rename and reorder', async () => {
    const box = await sandbox();
    try {
      const notebook = await box.library.createNotebook('Química');
      const first = await box.notebooks.addPage(notebook.id);
      const second = await box.notebooks.addPage(notebook.id);
      const firstPath = box.notebooks.pagePath(notebook.id, first.id);
      const before = await readFile(firstPath, 'utf8');

      const renamed = await box.notebooks.renamePage(notebook.id, first.id, 'Introducción');
      expect(renamed.id).toBe(first.id);
      expect(renamed.name).toBe('Introducción');
      await box.notebooks.reorderPages(notebook.id, [second.id, first.id]);

      const opened = await box.notebooks.open(notebook.id);
      expect(opened.pages.map((page) => page.id)).toEqual([second.id, first.id]);
      expect(opened.pages[1].name).toBe('Introducción');
      expect(await readFile(firstPath, 'utf8')).toBe(before);
      expect(await exists(box.notebooks.pagePath(notebook.id, second.id))).toBe(true);
    } finally {
      await box.dispose();
    }
  });

  it('inserts before the first page and freezes page order, revision and vectors for OCR', async () => {
    const box = await sandbox();
    try {
      const notebook = await box.library.createNotebook('Captura');
      const first = await box.notebooks.addPage(notebook.id, { file: drawing([pen('antes')]) });
      const inserted = await box.notebooks.addPage(notebook.id, { afterPageId: null });
      const snapshot = await box.notebooks.snapshot(notebook.id);
      await box.notebooks.reorderPages(notebook.id, [first.id, inserted.id]);
      await writeFile(box.notebooks.pagePath(notebook.id, first.id), serialize(drawing([pen('después')])));

      expect(snapshot.pages.map((page) => page.id)).toEqual([inserted.id, first.id]);
      expect(snapshot.pages[1].file?.strokes[0].id).toBe('antes');
      expect(snapshot.pages[1].revision).toMatch(/^[a-f0-9]{64}$/);
      expect((await box.notebooks.snapshot(notebook.id)).pages[0].revision).not.toBe(snapshot.pages[1].revision);
    } finally {
      await box.dispose();
    }
  });

  it('persists each page to its own file, so one write never reaches another page', async () => {
    const box = await sandbox();
    try {
      const notebook = await box.library.createNotebook('Cálculo');
      const first = await box.notebooks.addPage(notebook.id);
      const second = await box.notebooks.addPage(notebook.id);
      const firstPath = box.notebooks.pagePath(notebook.id, first.id);
      const secondPath = box.notebooks.pagePath(notebook.id, second.id);

      const store = new DocumentStore({ saveDelayMs: 1 });
      const repo = new FsDrawingRepository();
      const [firstHandle, secondHandle] = await Promise.all([
        store.acquire(firstPath, repo),
        store.acquire(secondPath, repo),
      ]);
      firstHandle.commit(drawing([pen('solo-uno')]));
      await store.flushPath(firstPath);

      const secondFile = (await box.notebooks.pageFile(notebook.id, second.id)).file;
      expect(secondFile.strokes).toHaveLength(0);

      secondHandle.commit(drawing([pen('solo-dos')]));
      await store.flushPath(secondPath);
      expect((await box.notebooks.pageFile(notebook.id, first.id)).file.strokes.map((stroke) => stroke.id))
        .toEqual(['solo-uno']);
      expect((await box.notebooks.pageFile(notebook.id, second.id)).file.strokes.map((stroke) => stroke.id))
        .toEqual(['solo-dos']);

      firstHandle.release();
      secondHandle.release();
    } finally {
      await box.dispose();
    }
  });

  it('duplicates a page with a fresh id and an identical copy', async () => {
    const box = await sandbox();
    try {
      const notebook = await box.library.createNotebook('Biología');
      const page = await box.notebooks.addPage(notebook.id);
      await writeFile(
        box.notebooks.pagePath(notebook.id, page.id),
        serialize(drawing([pen('original')])),
      );
      const copy = await box.notebooks.duplicatePage(notebook.id, page.id);
      expect(copy.id).not.toBe(page.id);
      expect((await box.notebooks.pageFile(notebook.id, copy.id)).file.strokes.map((stroke) => stroke.id))
        .toEqual(['original']);
      expect((await box.notebooks.pageFile(notebook.id, page.id)).file.strokes.map((stroke) => stroke.id))
        .toEqual(['original']);
      const opened = await box.notebooks.open(notebook.id);
      expect(opened.pages.map((candidate) => candidate.id)).toEqual([page.id, copy.id]);
    } finally {
      await box.dispose();
    }
  });

  it('deletes to the trash and restores the same id, name and position', async () => {
    const box = await sandbox();
    try {
      const notebook = await box.library.createNotebook('Historia');
      const first = await box.notebooks.addPage(notebook.id);
      const middle = await box.notebooks.addPage(notebook.id);
      const last = await box.notebooks.addPage(notebook.id);
      await writeFile(
        box.notebooks.pagePath(notebook.id, middle.id),
        serialize(drawing([pen('recuperable')])),
      );
      await box.notebooks.deletePage(notebook.id, middle.id);
      expect(await new NotebookService(box.library).deletedPages(notebook.id)).toEqual([{ id: middle.id, name: middle.name }]);
      expect((await box.notebooks.open(notebook.id)).pages.map((page) => page.id))
        .toEqual([first.id, last.id]);
      expect(await exists(box.notebooks.pagePath(notebook.id, middle.id))).toBe(false);

      const restored = await box.notebooks.restorePage(notebook.id, middle.id);
      expect(restored?.id).toBe(middle.id);
      expect(restored?.name).toBe(middle.name);
      expect(restored?.position).toBe(1);
      expect((await box.notebooks.open(notebook.id)).pages.map((page) => page.id))
        .toEqual([first.id, middle.id, last.id]);
      expect((await box.notebooks.pageFile(notebook.id, middle.id)).file.strokes.map((stroke) => stroke.id))
        .toEqual(['recuperable']);
    } finally {
      await box.dispose();
    }
  });

  it('moves a page keeping its id and content; copying gives it a new id', async () => {
    const box = await sandbox();
    try {
      const source = await box.library.createNotebook('Origen');
      const target = await box.library.createNotebook('Destino');
      const page = await box.notebooks.addPage(source.id);
      await writeFile(
        box.notebooks.pagePath(source.id, page.id),
        serialize(drawing([pen('viajera')])),
      );

      const moved = await box.notebooks.movePage(source.id, page.id, target.id);
      expect(moved.id).toBe(page.id);
      expect((await box.notebooks.open(source.id)).pages).toHaveLength(0);
      expect(await exists(box.notebooks.pagePath(source.id, page.id))).toBe(false);
      expect((await box.notebooks.pageFile(target.id, page.id)).file.strokes.map((stroke) => stroke.id))
        .toEqual(['viajera']);

      const copied = await box.notebooks.copyPage(target.id, page.id, source.id);
      expect(copied.id).not.toBe(page.id);
      expect((await box.notebooks.pageFile(source.id, copied.id)).file.strokes.map((stroke) => stroke.id))
        .toEqual(['viajera']);
    } finally {
      await box.dispose();
    }
  });

  it('imports a board as a copy and converts it by trashing the source', async () => {
    const box = await sandbox();
    try {
      const notebook = await box.library.createNotebook('Cuaderno');
      const board = await box.library.create('Pizarra suelta');
      const imported = await box.notebooks.importBoard(notebook.id, board.id);
      expect(imported.name).toBe('Pizarra suelta');
      expect(imported.id).not.toBe(board.id);
      expect(box.library.entry(board.id)).not.toBeNull();

      const second = await box.library.create('Se convierte');
      const page = await box.notebooks.convertBoard(notebook.id, second.id);
      expect(page.name).toBe('Se convierte');
      expect(page.id).toBe(second.id);
      expect(box.library.entry(second.id)).toBeNull();
      expect((await box.notebooks.open(notebook.id)).pages).toHaveLength(2);
    } finally {
      await box.dispose();
    }
  });

  it('inserts board and page transfers at explicit positions without touching neighboring files', async () => {
    const box = await sandbox();
    try {
      const from = await box.library.createNotebook('Origen');
      const to = await box.library.createNotebook('Destino');
      const first = await box.notebooks.addPage(to.id);
      const last = await box.notebooks.addPage(to.id);
      const original = await box.notebooks.addPage(from.id, { file: drawing([pen('original')]) });
      const board = await box.library.create('Pizarra');
      await writeFile(box.library.pathOf(board.id), serialize(drawing([pen('presión')])));
      const copy = await box.notebooks.copyPage(from.id, original.id, to.id, null);
      const move = await box.notebooks.movePage(from.id, original.id, to.id, first.id);
      const converted = await box.notebooks.convertBoard(to.id, board.id, move.id);
      expect((await box.notebooks.open(to.id)).pages.map(({ id }) => id)).toEqual([
        copy.id, first.id, move.id, converted.id, last.id,
      ]);
      expect(move.id).toBe(original.id);
      expect(copy.id).not.toBe(original.id);
      expect(converted.id).toBe(board.id);
      expect((await box.notebooks.pageFile(to.id, converted.id)).file.strokes[0]).toMatchObject(pen('presión'));
      expect((await box.notebooks.pageFile(to.id, first.id)).file.strokes).toEqual([]);
    } finally {
      await box.dispose();
    }
  });
});

describe('page guides with ruling', () => {
  it('keeps drawing data untouched when only the guide changes', async () => {
    const box = await sandbox();
    try {
      const notebook = await box.library.createNotebook('Plantillas');
      const page = await box.notebooks.addPage(notebook.id);
      const path = box.notebooks.pagePath(notebook.id, page.id);
      const file = drawing([pen('trazo')]);
      file.pageGuide = {
        mode: 'a4-cornell', visible: true, ruling: 'grid',
        cornell: { header: 0.12, cue: 0.28, summary: 0.18, margin: 0.05 },
      };
      await writeFile(path, serialize(file));
      const loaded = (await box.notebooks.pageFile(notebook.id, page.id)).file;
      expect(loaded.strokes.map((stroke) => stroke.id)).toEqual(['trazo']);
      expect(loaded.pageGuide?.ruling).toBe('grid');
      expect(loaded.pageGuide?.mode).toBe('a4-cornell');
    } finally {
      await box.dispose();
    }
  });
});
