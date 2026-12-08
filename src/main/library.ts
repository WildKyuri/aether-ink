import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { createDefaultFile, type BlackboardFile } from '../core/entities';
import { deserialize, serialize } from '../core/file-format';
import { atomicWrite } from './fs-repository';
import { isInside, sanitizeName, uniquePath } from './names';

interface LibraryEntry {
  id: string;
  name: string;
  fileName: string;
  createdAt: number;
  updatedAt: number;
}

interface LibraryIndex {
  version: 1;
  documents: LibraryEntry[];
}

const ID = /^[a-z0-9-]{8,64}$/;

function validEntry(value: unknown): value is LibraryEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<LibraryEntry>;
  return typeof entry.id === 'string' && ID.test(entry.id) &&
    typeof entry.name === 'string' && entry.name.length > 0 && entry.name.length <= 200 &&
    typeof entry.fileName === 'string' &&
    entry.fileName === basename(entry.fileName) &&
    entry.fileName.toLowerCase().endsWith('.blackboard') &&
    typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) &&
    typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt);
}

/**
 * Document identity lives in an index, not in the file name: renaming a drawing moves its file
 * and keeps its id, and a stale write can only ever target the bytes it was told to replace.
 */
export class Library {
  private index: LibraryIndex = { version: 1, documents: [] };
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    readonly drawingsDir: string,
    readonly trashDir: string,
    readonly indexFile: string,
  ) {}

  async init(): Promise<void> {
    await mkdir(this.drawingsDir, { recursive: true });
    await mkdir(this.trashDir, { recursive: true });
    let stored: LibraryIndex | null = null;
    try {
      const parsed = JSON.parse(await readFile(this.indexFile, 'utf8')) as Partial<LibraryIndex>;
      if (parsed.version === 1 && Array.isArray(parsed.documents)) {
        stored = {
          version: 1,
          documents: parsed.documents.filter(validEntry),
        };
      }
    } catch {
      stored = null;
    }

    const files = new Set(
      (await readdir(this.drawingsDir)).filter((name) => name.toLowerCase().endsWith('.blackboard')),
    );
    const documents: LibraryEntry[] = [];
    for (const entry of stored?.documents ?? []) {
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
      });
    }
    this.index = { version: 1, documents };
    await this.persist();
  }

  list(): LibraryEntry[] {
    return [...this.index.documents].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  entry(id: string): LibraryEntry | null {
    return this.index.documents.find((entry) => entry.id === id) ?? null;
  }

  pathOf(id: string): string {
    const entry = this.entry(id);
    if (!entry) throw new Error('El documento ya no existe en la biblioteca.');
    const path = resolve(join(this.drawingsDir, entry.fileName));
    if (!isInside(this.drawingsDir, path)) throw new Error('Ruta de documento fuera de la biblioteca.');
    return path;
  }

  pathFor(entry: LibraryEntry): string {
    return this.pathOf(entry.id);
  }

  async create(name: string): Promise<LibraryEntry> {
    const now = Date.now();
    const fileName = basename(uniquePath(this.drawingsDir, sanitizeName(name), 'blackboard'));
    await atomicWrite(join(this.drawingsDir, fileName), serialize(createDefaultFile()));
    const entry: LibraryEntry = { id: randomUUID(), name: sanitizeName(name), fileName, createdAt: now, updatedAt: now };
    this.index.documents.push(entry);
    await this.persist();
    return entry;
  }

  /**
   * Copy an existing `.blackboard` into the library. The source is only read; a file that
   * cannot be parsed is refused instead of being rewritten or partially imported.
   */
  async importFile(sourcePath: string): Promise<LibraryEntry> {
    const content = await readFile(sourcePath, 'utf8');
    const parsed = deserialize(content);
    if (parsed.readonly || parsed.warnings.includes('Invalid JSON')) {
      throw new Error('El archivo no es un .blackboard válido; no se modificó ni se importó.');
    }
    const now = Date.now();
    const sourceName = sanitizeName(basename(sourcePath).replace(/\.blackboard$/i, ''));
    const fileName = basename(uniquePath(this.drawingsDir, sourceName, 'blackboard'));
    await atomicWrite(join(this.drawingsDir, fileName), serialize(parsed.file));
    const entry: LibraryEntry = { id: randomUUID(), name: sourceName, fileName, createdAt: now, updatedAt: now };
    this.index.documents.push(entry);
    await this.persist();
    return entry;
  }

  async rename(id: string, name: string): Promise<LibraryEntry> {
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

  async moveToTrash(id: string): Promise<void> {
    const entry = this.entry(id);
    if (!entry) return;
    const target = join(this.trashDir, `${entry.id}-${entry.fileName}`);
    await rm(target, { force: true });
    await rename(join(this.drawingsDir, entry.fileName), target);
    this.index.documents = this.index.documents.filter((candidate) => candidate.id !== id);
    await this.persist();
  }

  touch(id: string, when = Date.now()): void {
    const entry = this.entry(id);
    if (!entry) return;
    entry.updatedAt = when;
    void this.persist();
  }

  private persist(): Promise<void> {
    const content = JSON.stringify(this.index, null, 2);
    this.writeChain = this.writeChain
      .catch(() => {})
      .then(() => atomicWrite(this.indexFile, content));
    return this.writeChain;
  }
}

export type { LibraryEntry };
