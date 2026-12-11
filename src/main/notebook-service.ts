import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { access, link, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { BlackboardFile } from '../core/entities';
import { createDefaultFile } from '../core/entities';
import { deserialize, serialize } from '../core/file-format';
import type { LoadedDrawing } from '../core/ports';
import {
  createPageRef,
  defaultPageName,
  pageFileName,
  validateNotebookManifest,
  validatePageRef,
  type NotebookManifest,
  type NotebookPageRef,
} from '../core/notebook';
import { atomicWrite } from './fs-repository';
import type { Library } from './library';
import type { RecoveryStore } from './document-store';
import { sanitizeName } from './names';

export interface NotebookPageInfo {
  readonly id: string;
  readonly name: string;
  readonly position: number;
  readonly updatedAt: number;
  /** False when the manifest references a page file that is missing on disk. */
  readonly available: boolean;
}
export interface OpenNotebook {
  readonly id: string;
  readonly name: string;
  readonly folderId: string | null;
  readonly pages: readonly NotebookPageInfo[];
  readonly warnings: readonly string[];
}

interface TrashSidecar {
  version: 1;
  notebookId: string;
  page: NotebookPageRef;
  position: number;
  deletedAt: number;
}

interface PendingMove {
  from: string;
  to: string;
  pageId: string;
  after?: string | null;
}

/**
 * Owns notebook manifests and page files. Every page is a separate `.blackboard` with a
 * stable id, so page content can be persisted by `DocumentStore` per path: switching page,
 * notebook or view can never retarget a queued write.
 */
export class NotebookService {
  constructor(private readonly library: Library, private readonly recovery?: RecoveryStore) {}

  private get moveJournal(): string {
    return join(this.library.trashDir, 'pending-page-move.json');
  }

  private async readManifest(id: string): Promise<NotebookManifest> {
    if (!this.library.notebook(id)) throw new Error('El cuaderno ya no existe.');
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.library.manifestPath(id), 'utf8'));
    } catch {
      throw new Error('El cuaderno no se pudo leer.');
    }
    const manifest = validateNotebookManifest(parsed);
    if (!manifest || manifest.id !== id) throw new Error('El manifiesto del cuaderno no es válido.');
    return manifest;
  }

  private async writeManifest(manifest: NotebookManifest): Promise<void> {
    manifest.updatedAt = Date.now();
    await mkdir(this.library.pagesDir(manifest.id), { recursive: true });
    await atomicWrite(this.library.manifestPath(manifest.id), JSON.stringify(manifest, null, 2));
    this.library.touchNotebook(manifest.id, manifest.updatedAt);
  }

  private pageOf(manifest: NotebookManifest, pageId: string): NotebookPageRef {
    const page = manifest.pages.find((candidate) => candidate.id === pageId);
    if (!page) throw new Error('La página ya no existe en el cuaderno.');
    return page;
  }

  pagePath(notebookId: string, pageId: string): string {
    return join(this.library.pagesDir(notebookId), pageFileName(pageId));
  }

  async open(id: string): Promise<OpenNotebook> {
    const manifest = await this.readManifest(id);
    const warnings: string[] = [];
    const pages = manifest.pages.map((page, position): NotebookPageInfo => {
      const available = existsSync(this.pagePath(id, page.id));
      return { id: page.id, name: page.name || defaultPageName(position + 1), position, updatedAt: page.updatedAt, available };
    });
    if (pages.some((page) => !page.available)) {
      warnings.push('Alguna página no tiene archivo en disco; se conserva la entrada para no perder datos.');
    }
    const entry = this.library.notebook(id)!;
    return { id: manifest.id, name: entry.name, folderId: entry.folderId, pages, warnings };
  }

  async pageCount(id: string): Promise<number> {
    try {
      return (await this.readManifest(id)).pages.length;
    } catch {
      return 0;
    }
  }

  async pageFile(notebookId: string, pageId: string): Promise<LoadedDrawing> {
    const manifest = await this.readManifest(notebookId);
    this.pageOf(manifest, pageId);
    return this.readPage(notebookId, pageId);
  }

  private async readPage(notebookId: string, pageId: string): Promise<LoadedDrawing> {
    let content: string;
    try {
      content = await readFile(this.pagePath(notebookId, pageId), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error('La página no tiene archivo en disco.');
      }
      throw error;
    }
    return { ...deserialize(content), content, empty: content.trim() === '' };
  }

  private async writePage(notebookId: string, page: NotebookPageRef, file: BlackboardFile): Promise<void> {
    await mkdir(this.library.pagesDir(notebookId), { recursive: true });
    await atomicWrite(this.pagePath(notebookId, page.id), serialize(file));
  }

  async addPage(
    notebookId: string,
    options: { afterPageId?: string | null; name?: string; file?: BlackboardFile } = {},
  ): Promise<NotebookPageInfo> {
    const manifest = await this.readManifest(notebookId);
    const index = options.afterPageId === null ? 0 : this.insertionIndex(manifest, options.afterPageId);
    const page = createPageRef(sanitizeName(options.name ?? '', ''));
    await this.writePage(notebookId, page, options.file ?? createDefaultFile());
    manifest.pages.splice(index, 0, page);
    await this.writeManifest(manifest);
    return {
      id: page.id,
      name: page.name || defaultPageName(index + 1),
      position: index,
      updatedAt: page.updatedAt,
      available: true,
    };
  }

  async duplicatePage(notebookId: string, pageId: string): Promise<NotebookPageInfo> {
    const manifest = await this.readManifest(notebookId);
    const source = this.pageOf(manifest, pageId);
    const loaded = await this.pageFile(notebookId, pageId);
    if (loaded.readonly) throw new Error('La página original no se puede duplicar sin pérdida.');
    const index = manifest.pages.findIndex((candidate) => candidate.id === pageId) + 1;
    const copy = createPageRef(sanitizeName(`${source.name || defaultPageName(index)} copia`, 'Página copia'));
    await this.writePage(notebookId, copy, loaded.file);
    manifest.pages.splice(index, 0, copy);
    await this.writeManifest(manifest);
    return { id: copy.id, name: copy.name, position: index, updatedAt: copy.updatedAt, available: true };
  }

  async renamePage(notebookId: string, pageId: string, name: string): Promise<NotebookPageInfo> {
    const manifest = await this.readManifest(notebookId);
    const page = this.pageOf(manifest, pageId);
    const position = manifest.pages.indexOf(page);
    page.name = sanitizeName(name, '');
    page.updatedAt = Date.now();
    await this.writeManifest(manifest);
    return {
      id: page.id,
      name: page.name || defaultPageName(position + 1),
      position,
      updatedAt: page.updatedAt,
      available: existsSync(this.pagePath(notebookId, page.id)),
    };
  }

  async reorderPages(notebookId: string, orderedIds: readonly string[]): Promise<void> {
    const manifest = await this.readManifest(notebookId);
    const current = new Set(manifest.pages.map((page) => page.id));
    if (orderedIds.length !== current.size || orderedIds.some((id) => !current.has(id)) ||
        new Set(orderedIds).size !== orderedIds.length) {
      throw new Error('El orden de páginas no coincide con el cuaderno.');
    }
    const byId = new Map(manifest.pages.map((page) => [page.id, page]));
    manifest.pages = orderedIds.map((id) => byId.get(id)!);
    await this.writeManifest(manifest);
  }

  private trashPath(notebookId: string, pageId: string, extension: string): string {
    this.pagePath(notebookId, pageId);
    return join(this.library.trashDir, 'pages', `${notebookId}.${pageId}.${extension}`);
  }

  private insertionIndex(manifest: NotebookManifest, afterPageId?: string | null): number {
    if (afterPageId === undefined) return manifest.pages.length;
    if (afterPageId === null) return 0;
    this.pageOf(manifest, afterPageId);
    return manifest.pages.findIndex((page) => page.id === afterPageId) + 1;
  }

  async deletePage(notebookId: string, pageId: string): Promise<void> {
    const manifest = await this.readManifest(notebookId);
    const page = this.pageOf(manifest, pageId);
    const position = manifest.pages.findIndex((candidate) => candidate.id === pageId);
    const sidecar: TrashSidecar = {
      version: 1, notebookId, page, position, deletedAt: Date.now(),
    };
    await mkdir(join(this.library.trashDir, 'pages'), { recursive: true });
    await atomicWrite(this.trashPath(notebookId, pageId, 'json'), JSON.stringify(sidecar, null, 2));
    const source = this.pagePath(notebookId, pageId);
    const trash = this.trashPath(notebookId, pageId, 'blackboard');
    // Keep the live file until the recoverable copy and manifest are on disk.
    await this.linkPage(source, trash);
    manifest.pages.splice(position, 1);
    await this.writeManifest(manifest);
    await rm(source, { force: true });
  }

  private async linkPage(source: string, target: string): Promise<void> {
    try {
      await link(source, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' ||
          !(await readFile(source)).equals(await readFile(target))) throw error;
    }
  }

  async deletedPages(notebookId: string): Promise<Array<{ id: string; name: string }>> {
    const manifest = await this.readManifest(notebookId);
    const files = await readdir(join(this.library.trashDir, 'pages')).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const ids = files.filter((name) => name.startsWith(`${notebookId}.`) && name.endsWith('.json'))
      .map((name) => name.split('.')[1])
      .filter((id) => /^[a-z0-9-]{8,64}$/.test(id) &&
        existsSync(this.trashPath(notebookId, id, 'blackboard')) &&
        !manifest.pages.some((page) => page.id === id));
    const deleted = [];
    for (const id of ids) {
      const sidecar = await this.readTrash(notebookId, id);
      if (sidecar) deleted.push(sidecar);
    }
    return deleted.sort((a, b) => b.deletedAt - a.deletedAt)
      .map(({ page, position }) => ({ id: page.id, name: page.name || defaultPageName(position + 1) }));
  }

  private async readTrash(notebookId: string, pageId: string): Promise<TrashSidecar | null> {
    let sidecar: TrashSidecar;
    try {
      const parsed: unknown = JSON.parse(await readFile(this.trashPath(notebookId, pageId, 'json'), 'utf8'));
      sidecar = parsed as TrashSidecar;
    } catch {
      return null;
    }
    const page = validatePageRef(sidecar?.page);
    if (sidecar?.version !== 1 || sidecar.notebookId !== notebookId ||
        page?.id !== pageId || !Number.isSafeInteger(sidecar.position) || !Number.isFinite(sidecar.deletedAt)) return null;
    return { ...sidecar, page };
  }

  async restorePage(notebookId: string, pageId: string): Promise<NotebookPageInfo | null> {
    const sidecar = await this.readTrash(notebookId, pageId);
    if (!sidecar) return null;
    const { page } = sidecar;
    const manifest = await this.readManifest(notebookId);
    if (manifest.pages.some((page) => page.id === pageId)) return null;
    await mkdir(this.library.pagesDir(notebookId), { recursive: true });
    await this.linkPage(
      this.trashPath(notebookId, pageId, 'blackboard'),
      this.pagePath(notebookId, pageId),
    );
    const position = Math.min(Math.max(0, sidecar.position), manifest.pages.length);
    manifest.pages.splice(position, 0, page);
    await this.writeManifest(manifest);
    await rm(this.trashPath(notebookId, pageId, 'json'), { force: true });
    await rm(this.trashPath(notebookId, pageId, 'blackboard'), { force: true });
    return { id: pageId, name: page.name || defaultPageName(position + 1), position, updatedAt: page.updatedAt, available: true };
  }

  /** Move a page to another notebook, keeping its stable id and page content. */
  async movePage(
    fromNotebook: string,
    pageId: string,
    toNotebook: string,
    afterPageId?: string | null,
  ): Promise<NotebookPageInfo> {
    if (fromNotebook === toNotebook) throw new Error('La página ya pertenece a ese cuaderno.');
    await this.recoverPendingMove();
    const source = await this.readManifest(fromNotebook);
    this.pageOf(source, pageId);
    const target = await this.readManifest(toNotebook);
    if (!target.pages.some((page) => page.id === pageId)) this.insertionIndex(target, afterPageId);
    const oldPath = this.pagePath(fromNotebook, pageId);
    const newPath = this.pagePath(toNotebook, pageId);
    await access(oldPath);
    if (existsSync(newPath) && !(await readFile(oldPath)).equals(await readFile(newPath))) {
      throw new Error('El destino ya contiene otra versión de esta página.');
    }
    const move: PendingMove = { from: fromNotebook, to: toNotebook, pageId, after: afterPageId };
    await atomicWrite(this.moveJournal, JSON.stringify(move));
    return this.finishMove(move);
  }

  async recoverPendingMove(): Promise<void> {
    let value: Partial<PendingMove> | null;
    try {
      value = JSON.parse(await readFile(this.moveJournal, 'utf8')) as Partial<PendingMove>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    if (!value || typeof value.from !== 'string' || typeof value.to !== 'string' || value.from === value.to ||
        typeof value.pageId !== 'string' || (value.after != null && typeof value.after !== 'string')) {
      throw new Error('Hay un traslado de página pendiente inválido; se conservaron los archivos.');
    }
    await this.finishMove({ from: value.from, to: value.to, pageId: value.pageId, after: value.after });
  }

  private async finishMove({ from, to, pageId, after }: PendingMove): Promise<NotebookPageInfo> {
    const source = await this.readManifest(from);
    const target = await this.readManifest(to);
    const original = source.pages.find((page) => page.id === pageId);
    const previous = target.pages.findIndex((candidate) => candidate.id === pageId);
    const page = original ?? target.pages[previous];
    if (!page) throw new Error('No existe la página del traslado pendiente.');
    const index = previous < 0 ? this.insertionIndex(target, after) : previous;
    const oldPath = this.pagePath(from, pageId);
    const newPath = this.pagePath(to, pageId);
    if (original) {
      await this.linkPage(oldPath, newPath);
      if (previous < 0) {
        target.pages.splice(index, 0, page);
        await this.writeManifest(target);
      }
      source.pages = source.pages.filter((candidate) => candidate.id !== pageId);
      await this.writeManifest(source);
    } else {
      // The source manifest was already committed before the process stopped.
      const finalBytes = await readFile(newPath);
      if (existsSync(oldPath) && !(await readFile(oldPath)).equals(finalBytes)) {
        throw new Error('Las copias del traslado pendiente difieren; se conservaron ambos archivos.');
      }
    }
    await this.recovery?.rename(oldPath, newPath);
    await rm(oldPath, { force: true });
    await rm(this.moveJournal, { force: true });
    return { id: page.id, name: page.name || defaultPageName(index + 1), position: index, updatedAt: page.updatedAt, available: true };
  }

  /** Copy a page into another notebook with a fresh identity. */
  async copyPage(
    fromNotebook: string,
    pageId: string,
    toNotebook: string,
    afterPageId?: string | null,
  ): Promise<NotebookPageInfo> {
    const loaded = await this.pageFile(fromNotebook, pageId);
    if (loaded.readonly) throw new Error('La página original no se puede copiar sin pérdida.');
    const source = await this.readManifest(fromNotebook);
    const original = this.pageOf(source, pageId);
    const name = original.name || defaultPageName(source.pages.indexOf(original) + 1);
    return this.addPage(toNotebook, { afterPageId, name: `${name} copia`, file: loaded.file });
  }

  /** Copy a standalone board into a notebook page. The board is untouched. */
  async importBoard(notebookId: string, boardId: string, afterPageId?: string | null): Promise<NotebookPageInfo> {
    const entry = this.library.entry(boardId);
    if (!entry) throw new Error('La pizarra ya no existe.');
    const content = await readFile(this.library.pathOf(boardId), 'utf8');
    const parsed = deserialize(content);
    if (parsed.readonly || !content.trim()) throw new Error('La pizarra no se puede importar sin pérdida.');
    return this.addPage(notebookId, { afterPageId, name: entry.name, file: parsed.file });
  }

  /** Publish the board bytes under its existing id before retiring the independent board. */
  async convertBoard(notebookId: string, boardId: string, afterPageId?: string | null): Promise<NotebookPageInfo> {
    const board = this.library.entry(boardId);
    if (!board) throw new Error('La pizarra ya no existe.');
    const source = this.library.pathOf(boardId);
    const content = await readFile(source, 'utf8');
    if (!content.trim() || deserialize(content).readonly) throw new Error('La pizarra no se puede mover sin pérdida.');
    const manifest = await this.readManifest(notebookId);
    const existing = manifest.pages.findIndex((candidate) => candidate.id === boardId);
    const position = existing < 0 ? this.insertionIndex(manifest, afterPageId) : existing;
    const page: NotebookPageRef = {
      id: board.id, name: board.name, fileName: pageFileName(boardId),
      createdAt: board.createdAt, updatedAt: board.updatedAt,
    };
    await mkdir(this.library.pagesDir(notebookId), { recursive: true });
    await this.linkPage(source, this.pagePath(notebookId, boardId));
    if (existing < 0) {
      manifest.pages.splice(position, 0, page);
      await this.writeManifest(manifest);
    }
    await this.recovery?.rename(source, this.pagePath(notebookId, boardId));
    await this.library.moveToTrash(boardId);
    return { id: page.id, name: page.name, position, updatedAt: page.updatedAt, available: true };
  }

  async snapshot(notebookId: string): Promise<{ name: string; pages: Array<{
    id: string; name: string; revision: string | null; file: BlackboardFile | null;
  }> }> {
    const manifest = await this.readManifest(notebookId);
    const pages = [];
    for (const [position, page] of manifest.pages.entries()) {
      const loaded = await this.readPage(notebookId, page.id).catch(() => null);
      const valid = loaded && !loaded.readonly && !loaded.empty;
      pages.push({
        id: page.id, name: page.name || defaultPageName(position + 1),
        revision: valid && loaded.content !== undefined ? createHash('sha256').update(loaded.content).digest('hex') : null,
        file: valid ? loaded.file : null,
      });
    }
    return { name: this.library.notebook(notebookId)!.name, pages };
  }
}
