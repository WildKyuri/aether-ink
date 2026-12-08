import type { BlackboardFile } from './entities';

export interface LoadedDrawing {
  file: BlackboardFile;
  warnings: string[];
  readonly: boolean;
  /** Raw bytes read from disk. Used by the persistence layer to detect truncation. */
  content?: string;
  /** The raw content was zero-length/whitespace. */
  empty?: boolean;
}

export interface SaveOptions {
  /**
   * When false, a save must never create a missing file. The persistence layer uses this so a
   * delayed write can never resurrect a document that was deleted or renamed meanwhile.
   */
  create?: boolean;
  /** Compare against these exact bytes within the repository's write operation. */
  expectedContent?: string;
  /** Bytes already serialized by the document store for its checkpoint and write echo. */
  content?: string;
  /** Reject a queued write if its document was deleted or rebound meanwhile. */
  isCurrent?: () => boolean;
}

/** Repository port for drawing file persistence.
 *  Serialization is the repository's responsibility. */
export interface IDrawingRepository {
  load(path: string): Promise<LoadedDrawing>;
  save(path: string, file: BlackboardFile, options?: SaveOptions): Promise<void>;
  /** Read the just-written bytes back at integrity checkpoints. */
  verify?(path: string, expectedContent: string): Promise<boolean>;
  writeRaw(path: string, content: string): Promise<void>;
  create(folder: string, name: string, file: BlackboardFile): Promise<string>;
  exists(path: string): boolean;
  ensureFolder(path: string): Promise<void>;
  delete(path: string): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
}

/** The target document no longer exists at the path the write was addressed to. */
export class MissingDocumentError extends Error {
  constructor(readonly path: string) {
    super(`Document no longer exists: ${path}`);
    this.name = 'MissingDocumentError';
  }
}

export class DrawingConflictError extends Error {
  constructor(readonly path: string) {
    super(`Document changed on disk: ${path}`);
    this.name = 'DrawingConflictError';
  }
}
