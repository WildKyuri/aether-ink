import { mkdir, open, readFile, rename, rm, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { BlackboardFile } from '../core/entities';
import type { IDrawingRepository, LoadedDrawing, SaveOptions } from '../core/ports';
import { DrawingConflictError, MissingDocumentError } from '../core/ports';
import { deserialize, serialize } from '../core/file-format';

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Write through a sibling temp file and rename, so a crash mid-write leaves either the old
 * bytes or the new ones, never a truncated drawing.
 *
 * shortcut: the directory entry is not fsynced, a crash right after rename can lose the
 * rename itself; upgrade to an fsync of the parent directory when power-loss durability matters.
 */
export async function atomicWrite(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  const handle = await open(tmp, 'w');
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(tmp, path);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}

/** Filesystem repository confined to the application library directory. */
export class FsDrawingRepository implements IDrawingRepository {
  async load(path: string): Promise<LoadedDrawing> {
    let content: string;
    try {
      content = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new MissingDocumentError(path);
      }
      throw error;
    }
    const result = deserialize(content);
    return { ...result, content, empty: content.trim() === '' };
  }

  async save(path: string, drawingFile: BlackboardFile, options?: SaveOptions): Promise<void> {
    const content = options?.content ?? serialize(drawingFile);
    const current = await readIfExists(path);
    if (current === null) {
      // A queued write must never recreate a document that was deleted or renamed meanwhile.
      if (options?.create === false) throw new MissingDocumentError(path);
      await atomicWrite(path, content);
      return;
    }
    if (options?.isCurrent?.() === false) throw new MissingDocumentError(path);
    // Compare immediately before the rename. Single-instance desktop app: no second writer
    // exists inside Aether Ink, and anything else on disk is treated as a conflict.
    if (options?.expectedContent !== undefined &&
        current !== options.expectedContent && current !== content) {
      throw new DrawingConflictError(path);
    }
    await atomicWrite(path, content);
  }

  async verify(path: string, expectedContent: string): Promise<boolean> {
    return await readIfExists(path) === expectedContent;
  }

  async writeRaw(path: string, content: string): Promise<void> {
    await atomicWrite(path, content);
  }

  async create(folder: string, name: string, drawingFile: BlackboardFile): Promise<string> {
    const path = join(folder, name);
    await atomicWrite(path, serialize(drawingFile));
    return path;
  }

  exists(path: string): boolean {
    return existsSync(path);
  }

  async ensureFolder(path: string): Promise<void> {
    await mkdir(path, { recursive: true });
  }

  async delete(path: string): Promise<void> {
    await rm(path, { force: true });
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    await rename(oldPath, newPath);
  }
}
