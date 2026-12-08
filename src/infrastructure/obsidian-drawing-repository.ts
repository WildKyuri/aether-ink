import { App, TFile, normalizePath } from 'obsidian';
import type { IDrawingRepository, LoadedDrawing, SaveOptions } from '../domain/ports';
import { DrawingConflictError, MissingDocumentError } from '../domain/ports';
import type { BlackboardFile } from '../domain/entities';
import { serialize, deserialize } from '../application/file-format';

export class ObsidianDrawingRepository implements IDrawingRepository {
  constructor(private app: App) {}

  async load(path: string): Promise<LoadedDrawing> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`File not found: ${path}`);
    const content = await this.app.vault.read(file);
    const result = deserialize(content);
    return { ...result, content, empty: content.trim() === '' };
  }

  async save(path: string, drawingFile: BlackboardFile, options?: SaveOptions): Promise<void> {
    const content = options?.content ?? serialize(drawingFile);
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      if (options?.isCurrent || options?.expectedContent !== undefined) {
        await this.app.vault.process(file, (current) => {
          if (options.isCurrent?.() === false || file.path !== path ||
              this.app.vault.getAbstractFileByPath(path) !== file) {
            throw new MissingDocumentError(path);
          }
          if (options.expectedContent !== undefined && current !== options.expectedContent && current !== content) {
            throw new DrawingConflictError(path);
          }
          return content;
        });
      } else {
        await this.app.vault.modify(file, content);
      }
      return;
    }
    // A pending debounced write must never recreate a document that was deleted, renamed or
    // moved to another path while the write was queued: that resurrects stale content and can
    // leave two files claiming the same drawing.
    if (options?.create === false) throw new MissingDocumentError(path);
    await this.app.vault.create(path, content);
  }

  async verify(path: string, expectedContent: string): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return false;
    return await this.app.vault.read(file) === expectedContent;
  }

  async writeRaw(path: string, content: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      await this.app.vault.modify(file, content);
    } else {
      await this.app.vault.create(path, content);
    }
  }

  async create(folder: string, name: string, drawingFile: BlackboardFile): Promise<string> {
    const content = serialize(drawingFile);
    const path = normalizePath(folder ? `${folder}/${name}` : name);
    const file = await this.app.vault.create(path, content);
    return file.path;
  }

  exists(path: string): boolean {
    return !!this.app.vault.getAbstractFileByPath(path);
  }

  async ensureFolder(path: string): Promise<void> {
    if (path && !this.exists(path)) {
      await this.app.vault.createFolder(path);
    }
  }

  async delete(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      await this.app.fileManager.trashFile(file);
    }
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(oldPath);
    if (file instanceof TFile) {
      await this.app.vault.rename(file, newPath);
    }
  }
}
