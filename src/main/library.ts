import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { createDefaultFile, type BlackboardFile } from '../core/entities';
import { deserialize, serialize } from '../core/file-format';
import { insertRelative, type LibraryPlacement } from '../core/insertion';
import {
  createNotebookManifest,
  validateNotebookManifest,
  type NotebookManifest,
} from '../core/notebook';
import { atomicWrite } from './fs-repository';
import { isInside, sanitizeName, uniquePath } from './names';

interface BoardEntry {
  id: string;
  name: string;
  fileName: string;
  createdAt: number;
  updatedAt: number;
  folderId: string | null;
}

interface NotebookEntry {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  folderId: string | null;
}

interface FolderEntry {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: number;
  updatedAt: number;
}

interface LibraryIndex {
  version: 2;
  folders: FolderEntry[];
  documents: BoardEntry[];
  notebooks: NotebookEntry[];
  order: string[];
}

interface StoredIndex {
  version?: unknown;
  folders?: unknown;
  documents?: unknown;
  notebooks?: unknown;
  order?: unknown;
}

const ID = /^[a-z0-9-]{8,64}$/;

function validBase(value: unknown, nameMax = 200): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= nameMax;
}

function validBoard(value: unknown): value is Omit<BoardEntry, 'folderId'> & { folderId?: unknown } {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<BoardEntry>;
  return typeof entry.id === 'string' && ID.test(entry.id) &&
    validBase(entry.name) &&
    typeof entry.fileName === 'string' &&
    entry.fileName === basename(entry.fileName) &&
    entry.fileName.toLowerCase().endsWith('.blackboard') &&
    typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) &&
    typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt);
}

function validNotebook(value: unknown): value is NotebookEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<NotebookEntry>;
  return typeof entry.id === 'string' && ID.test(entry.id) &&
    validBase(entry.name) &&
    (entry.folderId === null || (typeof entry.folderId === 'string' && ID.test(entry.folderId))) &&
    typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) &&
    typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt);
}

function validFolder(value: unknown): value is FolderEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<FolderEntry>;
  return typeof entry.id === 'string' && ID.test(entry.id) &&
    validBase(entry.name) &&
    (entry.parentId === null || (typeof entry.parentId === 'string' && ID.test(entry.parentId))) &&
    typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) &&
    typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt);
}

/**
 * Document identity lives in an index, not in the file name: renaming a drawing moves its file
 * and keeps its id, and a stale write can only ever target the bytes it was told to replace.
 * Version 2 adds folders and notebooks; boards keep their original id, file and content.
 */
export class Library {
  private index: LibraryIndex = { version: 2, folders: [], documents: [], notebooks: [], order: [] };
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    readonly drawingsDir: string,
    readonly trashDir: string,
    readonly indexFile: string,
    readonly notebooksDir: string = join(resolve(drawingsDir, '..'), 'notebooks'),
  ) {}

  async init(): Promise<void> {
    await mkdir(this.drawingsDir, { recursive: true });
    await mkdir(this.trashDir, { recursive: true });
    await mkdir(this.notebooksDir, { recursive: true });
    const stored = await this.readIndex();

    const files = new Set(
      (await readdir(this.drawingsDir)).filter((name) => name.toLowerCase().endsWith('.blackboard')),
    );
    const documents: BoardEntry[] = [];
    for (const entry of stored.documents) {
      if (files.delete(entry.fileName)) documents.push(entry);
    }
    // A document present on disk without an index entry is adopted, never rewritten.
    for (const fileName of files) {
      const info = await stat(join(this.drawingsDir, fileName));
      documents.push({
        id: createHash('sha1').update(fileName).digest('hex').slice(0, 24),
        name: sanitizeName(fileName.replace(/\.blackboard$/i, '')),
        fileName,
        createdAt: info.birthtimeMs || info.mtimeMs,
        updatedAt: info.mtimeMs,
        folderId: null,
      });
    }

    const folders = stored.folders;
    const knownNotebooks = new Set(stored.notebooks.map((entry) => entry.id));
    const notebooks = stored.notebooks.filter((entry) => existsSync(this.notebookDir(entry.id)));
    // A notebook folder on disk without an index entry is adopted from its manifest.
    for (const candidate of await readdir(this.notebooksDir, { withFileTypes: true })) {
      if (!candidate.isDirectory() || knownNotebooks.has(candidate.name)) continue;
      const manifest = await this.readManifest(candidate.name);
      if (!manifest || manifest.id !== candidate.name) continue;
      notebooks.push({
        id: manifest.id,
        name: manifest.name,
        folderId: folders.some((folder) => folder.id === manifest.folderId) ? manifest.folderId : null,
        createdAt: manifest.createdAt,
        updatedAt: manifest.updatedAt,
      });
    }

    this.index = { version: 2, folders, documents, notebooks, order: stored.order };
    this.index.order = this.orderedIds();
    await this.persist();
  }

  private async readIndex(): Promise<Omit<LibraryIndex, 'version'>> {
    let content: string;
    try {
      content = await readFile(this.indexFile, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { folders: [], documents: [], notebooks: [], order: [] };
      throw error;
    }
    const parsed = JSON.parse(content) as StoredIndex | null;
    if (!parsed || (parsed.version !== 1 && parsed.version !== 2) || !Array.isArray(parsed.documents)) {
      throw new Error('El índice de biblioteca no es compatible; se conservó el archivo original.');
    }
    if (parsed.version === 1) {
      await writeFile(`${this.indexFile}.v1.bak`, content, { flag: 'wx', flush: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error;
      });
    }
    const folders = parsed.version === 2 && Array.isArray(parsed.folders)
      ? parsed.folders.filter(validFolder)
      : [];
    const documents: BoardEntry[] = [];
    for (const entry of parsed.documents) {
      if (!validBoard(entry)) continue;
      const folderId = typeof entry.folderId === 'string' && ID.test(entry.folderId)
        ? entry.folderId : null;
      documents.push({ ...entry, folderId });
    }
    const notebooks = parsed.version === 2 && Array.isArray(parsed.notebooks)
      ? parsed.notebooks.filter(validNotebook)
      : [];
    const order = Array.isArray(parsed.order) ? parsed.order.filter((id): id is string => typeof id === 'string') : [];
    return { folders, documents, notebooks, order };
  }

  private async readManifest(id: string): Promise<NotebookManifest | null> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.manifestPath(id), 'utf8'));
      return validateNotebookManifest(parsed);
    } catch {
      return null;
    }
  }

  list(): BoardEntry[] {
    return [...this.index.documents].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  folders(): FolderEntry[] {
    return [...this.index.folders].sort((a, b) => a.name.localeCompare(b.name));
  }

  notebooks(): NotebookEntry[] {
    return [...this.index.notebooks].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  orderedIds(): string[] {
    const remaining = new Set([...this.index.folders, ...this.index.notebooks, ...this.index.documents].map(({ id }) => id));
    const explicit = this.index.order.filter((id) => remaining.delete(id));
    if (!remaining.size) return explicit;
    return explicit.concat([...this.folders(), ...this.notebooks(), ...this.list()]
      .map(({ id }) => id).filter((id) => remaining.delete(id)));
  }

  async place(id: string, targetId: string | null, placement: LibraryPlacement): Promise<void> {
    const source = this.folder(id) ?? this.notebook(id) ?? this.entry(id);
    if (!source) throw new Error('El elemento ya no existe.');
    if (id === targetId) return;
    const target = targetId === null ? null : this.folder(targetId) ?? this.notebook(targetId) ?? this.entry(targetId);
    if (targetId !== null && !target) throw new Error('El elemento de destino ya no existe.');
    if (placement === 'inside' && target && !('parentId' in target)) throw new Error('El destino no es una carpeta.');
    if (placement !== 'inside' && !target) throw new Error('Falta el elemento de destino.');
    const parentId = placement === 'inside' ? targetId : target && ('parentId' in target ? target.parentId : target.folderId);
    if ('parentId' in source) this.validateFolderParent(id, parentId);
    const order = insertRelative(this.orderedIds(), id, placement === 'inside' ? null : targetId,
      placement === 'before' ? 'before' : 'after');
    const previousOrder = this.index.order;
    const previousParent = 'parentId' in source ? source.parentId : source.folderId;
    const setParent = (parent: string | null): void => {
      if ('parentId' in source) source.parentId = parent;
      else source.folderId = parent;
    };
    setParent(parentId);
    this.index.order = order;
    try {
      await this.persist();
    } catch (error) {
      setParent(previousParent);
      this.index.order = previousOrder;
      throw error;
    }
  }

  entry(id: string): BoardEntry | null {
    return this.index.documents.find((entry) => entry.id === id) ?? null;
  }

  notebook(id: string): NotebookEntry | null {
    return this.index.notebooks.find((entry) => entry.id === id) ?? null;
  }

  folder(id: string): FolderEntry | null {
    return this.index.folders.find((entry) => entry.id === id) ?? null;
  }

  pathOf(id: string): string {
    const entry = this.entry(id);
    if (!entry) throw new Error('El documento ya no existe en la biblioteca.');
    const path = resolve(join(this.drawingsDir, entry.fileName));
    if (!isInside(this.drawingsDir, path)) throw new Error('Ruta de documento fuera de la biblioteca.');
    return path;
  }

  pathFor(entry: BoardEntry): string {
    return this.pathOf(entry.id);
  }

  notebookDir(id: string): string {
    if (!ID.test(id)) throw new Error('Cuaderno inválido.');
    const path = resolve(join(this.notebooksDir, id));
    if (!isInside(this.notebooksDir, path)) throw new Error('Ruta de cuaderno fuera de la biblioteca.');
    return path;
  }

  manifestPath(id: string): string {
    return join(this.notebookDir(id), 'notebook.json');
  }

  pagesDir(id: string): string {
    return join(this.notebookDir(id), 'pages');
  }

  async create(name: string, folderId: string | null = null): Promise<BoardEntry> {
    if (folderId !== null && !this.folder(folderId)) throw new Error('La carpeta de destino no existe.');
    const now = Date.now();
    const fileName = basename(uniquePath(this.drawingsDir, sanitizeName(name), 'blackboard'));
    await atomicWrite(join(this.drawingsDir, fileName), serialize(createDefaultFile()));
    const entry: BoardEntry = {
      id: randomUUID(), name: sanitizeName(name), fileName, createdAt: now, updatedAt: now, folderId,
    };
    this.index.documents.push(entry);
    await this.persist();
    return entry;
  }

  async createNotebook(name: string, folderId: string | null = null): Promise<NotebookEntry> {
    if (folderId !== null && !this.folder(folderId)) throw new Error('La carpeta de destino no existe.');
    const manifest = createNotebookManifest(sanitizeName(name, 'Cuaderno'), folderId);
    await mkdir(this.pagesDir(manifest.id), { recursive: true });
    await atomicWrite(this.manifestPath(manifest.id), JSON.stringify(manifest, null, 2));
    const entry: NotebookEntry = {
      id: manifest.id,
      name: manifest.name,
      folderId,
      createdAt: manifest.createdAt,
      updatedAt: manifest.updatedAt,
    };
    this.index.notebooks.push(entry);
    await this.persist();
    return entry;
  }

  /**
   * Copy an existing `.blackboard` into the library. The source is only read; a file that
   * cannot be parsed is refused instead of being rewritten or partially imported.
   */
  async importFile(sourcePath: string, folderId: string | null = null): Promise<BoardEntry> {
    const content = await readFile(sourcePath, 'utf8');
    const parsed = deserialize(content);
    if (parsed.readonly || parsed.warnings.includes('Invalid JSON')) {
      throw new Error('El archivo no es un .blackboard válido; no se modificó ni se importó.');
    }
    const now = Date.now();
    const sourceName = sanitizeName(basename(sourcePath).replace(/\.blackboard$/i, ''));
    const fileName = basename(uniquePath(this.drawingsDir, sourceName, 'blackboard'));
    await atomicWrite(join(this.drawingsDir, fileName), serialize(parsed.file));
    const entry: BoardEntry = {
      id: randomUUID(), name: sourceName, fileName, createdAt: now, updatedAt: now, folderId,
    };
    this.index.documents.push(entry);
    await this.persist();
    return entry;
  }

  async rename(id: string, name: string): Promise<BoardEntry> {
    const entry = this.entry(id);
    if (!entry) throw new Error('El documento ya no existe.');
    const nextName = sanitizeName(name);
    if (nextName === entry.name) return entry;
    const target = basename(uniquePath(this.drawingsDir, nextName, 'blackboard'));
    await rename(join(this.drawingsDir, entry.fileName), join(this.drawingsDir, target));
    entry.name = nextName;
    entry.fileName = target;
    entry.updatedAt = Date.now();
    await this.persist();
    return entry;
  }

  async renameNotebook(id: string, name: string): Promise<NotebookEntry> {
    const entry = this.notebook(id);
    if (!entry) throw new Error('El cuaderno ya no existe.');
    const nextName = sanitizeName(name, 'Cuaderno');
    const manifest = await this.readManifest(id);
    if (!manifest) throw new Error('El manifiesto del cuaderno no se pudo leer.');
    manifest.name = nextName;
    manifest.updatedAt = Date.now();
    await atomicWrite(this.manifestPath(id), JSON.stringify(manifest, null, 2));
    entry.name = nextName;
    entry.updatedAt = manifest.updatedAt;
    await this.persist();
    return entry;
  }

  async moveToTrash(id: string): Promise<void> {
    const entry = this.entry(id);
    if (!entry) return;
    const target = uniquePath(this.trashDir, `${entry.id}-${entry.fileName.slice(0, -11)}`, 'blackboard');
    await rename(join(this.drawingsDir, entry.fileName), target);
    this.index.documents = this.index.documents.filter((candidate) => candidate.id !== id);
    await this.persist();
  }

  async moveNotebookToTrash(id: string): Promise<void> {
    const entry = this.notebook(id);
    if (!entry) return;
    const target = join(this.trashDir, `notebook-${id}-${randomUUID()}`);
    await rename(this.notebookDir(id), target);
    this.index.notebooks = this.index.notebooks.filter((candidate) => candidate.id !== id);
    await this.persist();
  }

  /** Reparent a board or notebook. Identity and file names stay untouched. */
  async move(id: string, kind: 'board' | 'notebook', folderId: string | null): Promise<void> {
    if (folderId !== null && !this.folder(folderId)) throw new Error('La carpeta de destino no existe.');
    const entry = kind === 'board' ? this.entry(id) : this.notebook(id);
    if (!entry) throw new Error('El elemento ya no existe.');
    entry.folderId = folderId;
    entry.updatedAt = Date.now();
    if (kind === 'notebook') {
      const manifest = await this.readManifest(id);
      if (manifest) {
        manifest.folderId = folderId;
        manifest.updatedAt = entry.updatedAt;
        await atomicWrite(this.manifestPath(id), JSON.stringify(manifest, null, 2));
      }
    }
    await this.persist();
  }

  async createFolder(name: string, parentId: string | null = null): Promise<FolderEntry> {
    if (parentId !== null && !this.folder(parentId)) throw new Error('La carpeta padre no existe.');
    const now = Date.now();
    const entry: FolderEntry = {
      id: randomUUID(), name: sanitizeName(name, 'Carpeta'), parentId, createdAt: now, updatedAt: now,
    };
    this.index.folders.push(entry);
    await this.persist();
    return entry;
  }

  async renameFolder(id: string, name: string): Promise<FolderEntry> {
    const entry = this.folder(id);
    if (!entry) throw new Error('La carpeta ya no existe.');
    entry.name = sanitizeName(name, 'Carpeta');
    entry.updatedAt = Date.now();
    await this.persist();
    return entry;
  }

  async moveFolder(id: string, parentId: string | null): Promise<void> {
    const entry = this.folder(id);
    if (!entry) throw new Error('La carpeta ya no existe.');
    this.validateFolderParent(id, parentId);
    entry.parentId = parentId;
    entry.updatedAt = Date.now();
    await this.persist();
  }

  private validateFolderParent(id: string, parentId: string | null): void {
    if (parentId === id) throw new Error('Una carpeta no puede contenerse a sí misma.');
    const visited = new Set<string>();
    for (let cursor = parentId; cursor !== null;) {
      if (cursor === id || visited.has(cursor)) throw new Error('Una carpeta no puede moverse dentro de su propia descendencia.');
      visited.add(cursor);
      cursor = this.folder(cursor)?.parentId ?? null;
    }
    if (parentId !== null && !this.folder(parentId)) throw new Error('La carpeta de destino no existe.');
  }

  /**
   * Delete a folder by moving it to the trash index, not by deleting its children. Children
   * are reparented to the deleted folder's parent so nothing becomes unreachable.
   */
  async deleteFolder(id: string): Promise<void> {
    const entry = this.folder(id);
    if (!entry) return;
    for (const folder of this.index.folders) {
      if (folder.parentId === id) folder.parentId = entry.parentId;
    }
    for (const board of this.index.documents) {
      if (board.folderId === id) board.folderId = entry.parentId;
    }
    for (const notebook of this.index.notebooks) {
      if (notebook.folderId === id) notebook.folderId = entry.parentId;
    }
    this.index.folders = this.index.folders.filter((candidate) => candidate.id !== id);
    await this.persist();
  }

  touch(id: string, when = Date.now()): void {
    const entry = this.entry(id);
    if (!entry) return;
    entry.updatedAt = when;
    void this.persist().catch((error) => console.error('No se pudo actualizar el índice de biblioteca:', error));
  }

  touchNotebook(id: string, when = Date.now()): void {
    const entry = this.notebook(id);
    if (!entry) return;
    entry.updatedAt = when;
    void this.persist().catch((error) => console.error('No se pudo actualizar el índice de biblioteca:', error));
  }

  private persist(): Promise<void> {
    this.index.order = this.orderedIds();
    const content = JSON.stringify(this.index, null, 2);
    this.writeChain = this.writeChain
      .catch(() => {})
      .then(() => atomicWrite(this.indexFile, content));
    return this.writeChain;
  }
}

export type { BoardEntry, FolderEntry, NotebookEntry };
export type LibraryEntry = BoardEntry;
