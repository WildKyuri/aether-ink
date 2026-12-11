import type { BlackboardFile, Stroke } from '../core/entities';
import type { IDrawingRepository } from '../core/ports';
import { DrawingConflictError } from '../core/ports';
import { serialize, deserialize } from '../core/file-format';
import { performanceDiagnostics } from '../core/performance-diagnostics';
export interface RecoveryStore {
  load(path: string, conflict?: boolean): Promise<{ content: string; savedAt: number } | null>;
  save(path: string, content: string, conflict?: boolean): Promise<void>;
  remove(path: string): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
}

/** Last known-good content recovered for a document whose on-disk copy was unreadable. */
export interface RecoveryInfo {
  readonly savedAt: number;
  readonly strokeCount: number;
}

export interface PersistenceEvent {
  readonly kind: 'saved' | 'save' | 'save-failed' | 'reconcile-invalid' | 'reconcile-empty' | 'reconcile-conflict' | 'recovery';
  readonly path: string;
  readonly error?: unknown;
}

/**
 * A handle to the shared document for one file path, held by a single mounted surface.
 * Each acquire() returns a distinct handle (a distinct subscriber identity), so a commit
 * from one surface notifies its siblings but never itself.
 *
 * The handle is bound to the document ENTRY, not to a mutable path string: renaming the file
 * updates the entry and every live handle keeps writing to the same document.
 */
export interface SharedDocumentHandle {
  /** Current path of the bound document (changes after a rename). */
  getPath(): string;
  /** Canonical strokes for the path (authoritative across all surfaces). */
  getStrokes(): Stroke[];
  /** Canonical file (for the saved width/height used as a stable fit reference). */
  getFile(): BlackboardFile;
  /** True when the on-disk copy was unreadable/recovered and writes are blocked. */
  isReadonly(): boolean;
  /** Recovery metadata when the canonical state came from a snapshot. */
  getRecovery(): RecoveryInfo | null;
  /** Accept a recovered document and allow it to be written back over the damaged file. */
  confirmRecovery(): void;
  /** Register this surface's refresh callback (fired when a sibling or external edit lands). */
  subscribe(onChange: () => void): void;
  /** Replace the canonical document, persist (debounced), and refresh sibling surfaces. */
  commit(file: BlackboardFile): void;
  /** Release this surface's reference; the entry is dropped when the last surface unmounts. */
  release(): void;
}

interface Entry {
  path: string;
  file: BlackboardFile;
  subscribers: Map<symbol, () => void>;
  refCount: number;
  pendingContent: string | null;
  repo: IDrawingRepository;
  revision: number;
  persistedRevision: number;
  checkpointRevision: number;
  dirty: boolean;
  conflicted: boolean;
  writing: boolean;
  failed: boolean;
  retryCount: number;
  saveTimer: ReturnType<typeof setTimeout> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  forceCheckpoint: boolean;
  idleWaiters: Array<() => void>;
  removeWhenIdle: boolean;
  /** The document was deleted or replaced; in-flight and queued writes must abort. */
  discarded: boolean;
  readonly: boolean;
  recovery: RecoveryInfo | null;
  lastVerifiedContent: string | null;
  lastCheckpointAt: number;
  lastReconcileToken: number;
  lastWriteToken: number;
}

export interface DocumentStoreOptions {
  saveDelayMs?: number;
  recovery?: RecoveryStore;
  /** Minimum interval between crash-recovery snapshots of the same drawing. */
  snapshotIntervalMs?: number;
  now?: () => number;
  onEvent?: (event: PersistenceEvent) => void;
}

const MAX_RETRIES = 5;

class WriteVerificationError extends Error {
  constructor(readonly path: string) {
    super(`Saved content could not be verified: ${path}`);
    this.name = 'WriteVerificationError';
  }
}

/**
 * Single source of truth for `.blackboard` stroke data, keyed by file path. Every mounted
 * surface (full-page view, Markdown embed, Canvas node) of the same file shares one canonical
 * document. A commit from any surface updates the canonical strokes, saves once (debounced),
 * and synchronously refreshes the other surfaces, so a stroke drawn on one shows on all of
 * them right away. External edits arrive through reconcile(), which ignores echoes of the
 * store's own writes.
 *
 * Persistence guarantees:
 * - one writer per document: writes are serialized and coalesced to the newest revision;
 * - a write is addressed to the document entry, so a rename or a view reuse cannot retarget it;
 * - a save never creates a missing file, so a delayed write cannot resurrect a deleted path;
 * - unreadable/truncated disk content is never treated as a legitimate empty drawing;
 * - the entry survives until its pending write settles, so a new surface cannot read stale
 *   bytes from disk while the previous surface's last edit is still being written.
 */
export class DocumentStore {
  private entries = new Map<string, Entry>();
  private pendingLoads = new Map<string, Promise<Entry>>();
  private invalidationVersion = new Map<string, number>();
  private reconcileToken = 0;
  private readonly saveDelayMs: number;
  private readonly snapshotIntervalMs: number;
  private readonly now: () => number;
  private readonly recovery: RecoveryStore | null;
  private onEvent: ((event: PersistenceEvent) => void) | null;

  constructor(opts?: DocumentStoreOptions) {
    this.saveDelayMs = opts?.saveDelayMs ?? 250;
    this.snapshotIntervalMs = opts?.snapshotIntervalMs ?? 30_000;
    this.now = opts?.now ?? Date.now;
    this.recovery = opts?.recovery ?? null;
    this.onEvent = opts?.onEvent ?? null;
  }

  setEventHandler(handler: ((event: PersistenceEvent) => void) | null): void {
    this.onEvent = handler;
  }

  async acquire(path: string, repo: IDrawingRepository): Promise<SharedDocumentHandle> {
    let entry = this.entries.get(path);
    if (!entry) {
      let pending = this.pendingLoads.get(path);
      if (!pending) {
        pending = this.loadEntry(path, repo);
        this.pendingLoads.set(path, pending);
        const clear = () => {
          if (this.pendingLoads.get(path) === pending) this.pendingLoads.delete(path);
        };
        void pending.then(clear, clear);
      }
      entry = await pending;
    }
    if (this.entries.get(path) !== entry) {
      throw new Error(`Document removed while loading: ${path}`);
    }
    entry.refCount++;
    entry.removeWhenIdle = false;
    const id = Symbol('surface');
    const e = entry;
    let released = false;
    return {
      getPath: () => e.path,
      getStrokes: () => e.file.strokes,
      getFile: () => e.file,
      isReadonly: () => e.readonly,
      getRecovery: () => e.recovery,
      confirmRecovery: () => this.confirmRecovery(e),
      subscribe: (onChange) => { e.subscribers.set(id, onChange); },
      commit: (file) => {
        // A released handle belongs to a surface that already unmounted (or to a view that was
        // reused for another file). Its late writes must not reach the document.
        if (released) return;
        this.commit(e, id, file);
      },
      release: () => {
        if (released) return;
        released = true;
        this.release(e, id);
      },
    };
  }

  private async loadEntry(path: string, repo: IDrawingRepository): Promise<Entry> {
    const version = this.invalidationVersion.get(path) ?? 0;
    const started = performanceDiagnostics.begin();
    const loaded = await repo.load(path);
    performanceDiagnostics.end('documents.load.duration', started);
    performanceDiagnostics.count('documents.loads');
    if ((this.invalidationVersion.get(path) ?? 0) !== version) {
      throw new Error(`Document removed while loading: ${path}`);
    }

    let file = loaded.file;
    let readonly = loaded.readonly;
    let recovery: RecoveryInfo | null = null;
    const unreadable = loaded.warnings.includes('Invalid JSON') ||
      loaded.warnings.includes('Invalid file structure');

    // A zero-length file and a truncated write are indistinguishable on their own. When a
    // valid snapshot exists and the on-disk copy is empty or unparseable, the snapshot is the
    // only trustworthy state. It is loaded read-only: nothing is written back until the user
    // explicitly confirms the recovery.
    if (this.recovery && (unreadable || (loaded.empty ?? false))) {
      try {
        const snapshot = await this.recovery.load(path);
        if (snapshot) {
          const decoded = deserialize(snapshot.content);
          if (!decoded.readonly && decoded.file.strokes.length > 0) {
            file = decoded.file;
            readonly = true;
            recovery = { savedAt: snapshot.savedAt, strokeCount: decoded.file.strokes.length };
            this.emit({ kind: 'recovery', path });
          }
        }
      } catch (error) {
        this.emit({ kind: 'recovery', path, error });
      }
    }

    if ((this.invalidationVersion.get(path) ?? 0) !== version) {
      throw new Error(`Document removed while loading: ${path}`);
    }
    const entry: Entry = {
      path,
      file,
      subscribers: new Map(),
      refCount: 0,
      pendingContent: null,
      repo,
      revision: 0,
      persistedRevision: 0,
      checkpointRevision: 0,
      dirty: false,
      conflicted: false,
      writing: false,
      failed: false,
      retryCount: 0,
      saveTimer: null,
      retryTimer: null,
      forceCheckpoint: false,
      idleWaiters: [],
      removeWhenIdle: false,
      discarded: false,
      readonly,
      recovery,
      lastVerifiedContent: loaded.content ?? null,
      lastCheckpointAt: 0,
      lastReconcileToken: this.reconcileToken,
      lastWriteToken: 0,
    };
    this.entries.set(path, entry);
    performanceDiagnostics.gauge('documents.open', this.entries.size);
    if (readonly) performanceDiagnostics.count('documents.readonly');
    return entry;
  }

  /**
   * Reserve an ordering token for an external read that is about to start. Reconcile ignores
   * any result whose token is older than the last applied one, so two `modify` events whose
   * reads finish out of order cannot revert the document to older bytes.
   */
  async beginReconcile(path: string): Promise<number | null> {
    const pending = this.pendingLoads.get(path);
    if (pending) {
      try { await pending; } catch { return null; }
    }
    const entry = this.entries.get(path);
    if (!entry) return null;
    this.reconcileToken = Math.max(entry.lastReconcileToken, this.reconcileToken) + 1;
    return this.reconcileToken;
  }

  /**
   * External edits (vault `modify`): refresh from disk unless the content is one of the store's
   * own writes. `token` orders concurrent reads: a slow read that started earlier can never
   * overwrite a newer accepted revision.
   */
  reconcile(path: string, diskContent: string, token?: number): 'reread' | void {
    const entry = this.entries.get(path);
    if (!entry) return;
    if (token !== undefined) {
      if (token <= entry.lastReconcileToken) return;
      if (token <= entry.lastWriteToken && diskContent !== entry.lastVerifiedContent &&
          diskContent !== entry.pendingContent) return 'reread';
      entry.lastReconcileToken = token;
    }
    if (diskContent === entry.lastVerifiedContent || diskContent === entry.pendingContent) return;
    if (entry.dirty && !entry.conflicted && diskContent === serialize(entry.file)) return;

    const parsed = deserialize(diskContent);
    const unreadable = parsed.warnings.includes('Invalid JSON') ||
      parsed.warnings.includes('Invalid file structure');
    if (unreadable || parsed.readonly) {
      this.emit({ kind: 'reconcile-invalid', path });
      return;
    }
    if (diskContent.trim() === '' && entry.file.strokes.length > 0) {
      // A zero-byte read is a truncated write far more often than a deliberate clear.
      this.emit({ kind: 'reconcile-empty', path });
      return;
    }
    if (entry.conflicted || entry.dirty || entry.writing || entry.failed) {
      this.markConflict(entry);
      return;
    }

    entry.file = parsed.file;
    entry.revision++;
    entry.lastVerifiedContent = diskContent;
    // A repaired/replaced file is trustworthy again: leave the recovered read-only state.
    entry.readonly = false;
    entry.recovery = null;
    for (const cb of entry.subscribers.values()) cb(); // genuine external edit: refresh everyone
    performanceDiagnostics.count('documents.reconcile.applied');
  }

  /**
   * Forget a file removed from the vault. Pending debounced writes must be cancelled or a
   * closing surface can recreate the deleted path through the repository's save fallback.
   * Existing handles become inert because commit/release resolve through `entries`.
   */
  discard(path: string): void {
    this.invalidationVersion.set(path, (this.invalidationVersion.get(path) ?? 0) + 1);
    const entry = this.entries.get(path);
    if (!entry) return;
    if (entry.saveTimer !== null) clearTimeout(entry.saveTimer);
    if (entry.retryTimer !== null) clearTimeout(entry.retryTimer);
    entry.saveTimer = null;
    entry.retryTimer = null;
    entry.dirty = false;
    entry.discarded = true;
    entry.subscribers.clear();
    this.entries.delete(path);
    this.resolveIdle(entry);
    if (this.recovery) {
      // A later document may reuse the same path. Do not offer it a snapshot belonging to
      // the deleted document.
      void this.recovery.remove(path);
    }
    performanceDiagnostics.gauge('documents.open', this.entries.size);
    performanceDiagnostics.gauge('documents.saveTimers.pending', this.pendingSaveCount());
  }

  /**
   * Move the shared entry to the document's new path. Obsidian emits `rename` after the file
   * has moved, so the entry must be rebound before any queued write starts. An already-running
   * write is allowed to settle, then the newest canonical revision is written to the new path.
   */
  async rename(oldPath: string, newPath: string): Promise<void> {
    if (oldPath === newPath) return;
    const pending = this.pendingLoads.get(oldPath);
    if (pending) {
      try { await pending; } catch { /* the load failed; nothing to migrate */ }
    }
    const entry = this.entries.get(oldPath);
    if (!entry) {
      if (this.recovery) {
        try { await this.recovery.rename(oldPath, newPath); } catch { /* bounded, best effort */ }
      }
      return;
    }
    if (entry.saveTimer !== null) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    this.entries.delete(oldPath);
    entry.path = newPath;
    entry.lastReconcileToken = this.reconcileToken;
    this.entries.set(newPath, entry);
    // Persist once at the destination even if the revision appeared clean. A write that was
    // in flight when Obsidian renamed the file may have completed against the old TFile.
    entry.dirty = true;
    this.enqueueWrite(entry, true);
    await this.whenIdle(entry);
    if (this.recovery) {
      try { await this.recovery.rename(oldPath, newPath); } catch { /* bounded, best effort */ }
    }
    performanceDiagnostics.count('documents.renamed');
    for (const cb of entry.subscribers.values()) cb();
  }

  /**
   * Immediately write every path with a pending debounced save and resolve once every write
   * has settled. Called when the app is about to be backgrounded or suspended (iPad lock
   * screen, tab hidden) and on plugin unload.
   */
  flushAll(): Promise<void> {
    const waits: Promise<void>[] = [];
    for (const entry of this.entries.values()) {
      if (entry.saveTimer !== null) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
        entry.dirty = true;
      }
      if (entry.dirty || entry.writing || entry.persistedRevision > entry.checkpointRevision) {
        entry.dirty = true;
        this.enqueueWrite(entry, true);
      }
      waits.push(this.whenIdle(entry));
    }
    performanceDiagnostics.gauge('documents.saveTimers.pending', this.pendingSaveCount());
    return Promise.all(waits).then(() => undefined);
  }

  /** Flush and wait for one document (used when its last surface closes). */
  async flushPath(path: string, requireSaved = false): Promise<void> {
    const entry = this.entries.get(path);
    if (!entry) return;
    if (entry.saveTimer !== null) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
      entry.dirty = true;
    }
    if (entry.dirty || entry.writing || entry.persistedRevision > entry.checkpointRevision) {
      entry.dirty = true;
      this.enqueueWrite(entry, true);
    }
    await this.whenIdle(entry);
    if (requireSaved && (entry.conflicted || entry.failed || entry.persistedRevision < entry.revision)) {
      throw new Error('Hay cambios sin guardar en el archivo.');
    }
  }

  private confirmRecovery(entry: Entry): void {
    if (entry.discarded || this.entries.get(entry.path) !== entry) return;
    if (!entry.readonly || !entry.recovery) return;
    entry.readonly = false;
    entry.recovery = null;
    entry.dirty = true;
    performanceDiagnostics.count('documents.recovery.confirmed');
    for (const cb of entry.subscribers.values()) cb();
    this.scheduleSave(entry);
  }

  private commit(entry: Entry, originId: symbol, file: BlackboardFile): void {
    if (entry.discarded || this.entries.get(entry.path) !== entry) return; // stale handle
    if (entry.readonly) return; // unreadable document: never overwrite it
    entry.file = file;
    entry.revision++;
    entry.dirty = true;
    entry.failed = false;
    entry.retryCount = 0;
    entry.removeWhenIdle = false;
    for (const [id, cb] of entry.subscribers) {
      if (id !== originId) cb(); // refresh siblings, never the committer
    }
    this.scheduleSave(entry);
  }

  private markConflict(entry: Entry): void {
    if (entry.conflicted) return;
    entry.conflicted = true;
    entry.dirty = true;
    if (entry.saveTimer !== null) clearTimeout(entry.saveTimer);
    if (entry.retryTimer !== null) clearTimeout(entry.retryTimer);
    entry.saveTimer = null;
    entry.retryTimer = null;
    this.emit({ kind: 'reconcile-conflict', path: entry.path });
    this.enqueueWrite(entry, true);
  }

  private scheduleSave(entry: Entry): void {
    if (entry.discarded) return;
    if (entry.saveTimer !== null) clearTimeout(entry.saveTimer);
    performanceDiagnostics.count('documents.saves.scheduled');
    entry.saveTimer = setTimeout(() => {
      entry.saveTimer = null;
      this.enqueueWrite(entry);
      performanceDiagnostics.gauge('documents.saveTimers.pending', this.pendingSaveCount());
    }, this.saveDelayMs);
    performanceDiagnostics.gauge('documents.saveTimers.pending', this.pendingSaveCount());
  }

  private enqueueWrite(entry: Entry, forceSnapshot = false): void {
    if (entry.discarded) {
      this.settle(entry);
      return;
    }
    if (forceSnapshot) entry.forceCheckpoint = true;
    if (entry.writing) return; // the running loop picks up the newer revision/checkpoint
    if (!entry.dirty) {
      this.settle(entry);
      return;
    }
    entry.writing = true;
    void this.writeLoop(entry, forceSnapshot);
  }

  private async writeLoop(entry: Entry, forceSnapshot: boolean): Promise<void> {
    try {
      while (entry.dirty && !entry.readonly && !entry.discarded) {
        entry.dirty = false;
        const snapshotFile = entry.file;
        const content = serialize(snapshotFile);
        const revision = entry.revision;
        const path = entry.path;
        const checkpoint = entry.conflicted || forceSnapshot || entry.forceCheckpoint || this.shouldCheckpoint(entry);
        forceSnapshot = false;
        if (checkpoint) entry.forceCheckpoint = false;
        try {
          const conflictAtStart = entry.conflicted;
          if (this.recovery && checkpoint) {
            try {
              await this.recovery.save(path, content, conflictAtStart);
              if (entry.discarded) {
                // Deletion raced the snapshot write. Remove the just-finished stale snapshot
                // so a future document at the same path cannot recover unrelated content.
                await this.recovery.remove(path);
                break;
              }
              if (conflictAtStart) entry.checkpointRevision = revision;
      } catch (error) {
              // A failed snapshot must never block the real write.
              this.emit({ kind: conflictAtStart ? 'save-failed' : 'recovery', path, error });
      }
    }
          if (entry.path !== path || (entry.conflicted && !conflictAtStart)) {
            entry.dirty = true;
            continue;
          }
          if (entry.conflicted) continue; // snapshot only; never overwrite the other version
          entry.pendingContent = content;
          await entry.repo.save(path, snapshotFile, {
            create: false,
            content,
            expectedContent: entry.lastVerifiedContent ?? undefined,
            isCurrent: () => !entry.discarded && !entry.conflicted && entry.path === path,
          });
          if (entry.repo.verify && !(await entry.repo.verify(path, content))) {
            throw new WriteVerificationError(path);
          }
          if (checkpoint) entry.lastCheckpointAt = this.now();
          entry.lastVerifiedContent = content;
          entry.lastWriteToken = this.reconcileToken;
          entry.persistedRevision = revision;
          if (checkpoint) entry.checkpointRevision = revision;
          entry.retryCount = 0;
          entry.failed = false;
          performanceDiagnostics.count('documents.saves.executed');
          if (revision === entry.revision) this.emit({ kind: 'saved', path });
        } catch (error) {
          if (entry.discarded) break;
          entry.dirty = true;
          if (checkpoint) entry.forceCheckpoint = true;
          if (entry.path !== path) {
            // The file was renamed while this write targeted the former path. Retry the
            // canonical revision immediately at the new destination.
            continue;
          }
          if (entry.conflicted) continue;
          if (error instanceof DrawingConflictError) {
            this.markConflict(entry);
            continue;
          }
          if (error instanceof WriteVerificationError) {
            // A different writer may have changed the file immediately after our save. Do not
            // overwrite it again automatically; retain the canonical state in memory and ask
            // the user to inspect the conflict.
            this.markConflict(entry);
            this.emit({ kind: 'save-failed', path, error });
            performanceDiagnostics.count('documents.saves.failed');
            continue;
          }
          entry.retryCount++;
          this.emit({ kind: 'save', path, error });
          if (entry.retryCount > MAX_RETRIES) {
            // Give up loudly instead of spinning forever. The canonical document stays in
            // memory; the next commit or flush retries from scratch.
            entry.dirty = false;
            entry.failed = true;
            this.emit({ kind: 'save-failed', path, error });
            performanceDiagnostics.count('documents.saves.failed');
            break;
          }
          this.scheduleRetry(entry);
          break;
        } finally {
          entry.pendingContent = null;
        }
      }
    } finally {
      entry.writing = false;
      this.settle(entry);
    }
  }

  private scheduleRetry(entry: Entry): void {
    if (entry.discarded || entry.retryTimer !== null) return;
    const delay = Math.min(1000 * entry.retryCount, 15_000);
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = null;
      this.enqueueWrite(entry);
    }, delay);
  }

  private shouldCheckpoint(entry: Entry): boolean {
    return entry.lastCheckpointAt === 0 ||
      this.now() - entry.lastCheckpointAt >= this.snapshotIntervalMs;
  }

  private whenIdle(entry: Entry): Promise<void> {
    if (!entry.writing && !entry.dirty && entry.saveTimer === null && entry.retryTimer === null) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => entry.idleWaiters.push(resolve));
  }

  private settle(entry: Entry): void {
    if (entry.writing || entry.dirty || entry.saveTimer !== null || entry.retryTimer !== null) return;
    this.resolveIdle(entry);
    if (!entry.conflicted && entry.removeWhenIdle && entry.refCount <= 0 && this.entries.get(entry.path) === entry) {
      this.entries.delete(entry.path);
      performanceDiagnostics.gauge('documents.open', this.entries.size);
    }
  }

  private resolveIdle(entry: Entry): void {
    const waiters = entry.idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  private release(entry: Entry, id: symbol): void {
    if (this.entries.get(entry.path) !== entry) return;
    entry.subscribers.delete(id);
    entry.refCount--;
    if (entry.refCount > 0) return;
    // Keep the entry reachable until the final write settles: a surface that mounts during
    // that window must reuse the canonical state, not re-read the older bytes still on disk.
    if (entry.saveTimer !== null) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
      entry.dirty = true;
    }
    if (entry.dirty || entry.writing || entry.persistedRevision > entry.checkpointRevision) {
      entry.dirty = true;
      this.enqueueWrite(entry, true);
    }
    entry.removeWhenIdle = true;
    this.settle(entry);
  }

  private pendingSaveCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.saveTimer !== null) count++;
    }
    return count;
  }

  private emit(event: PersistenceEvent): void {
    try {
      this.onEvent?.(event);
    } catch {
      // Diagnostics must never break persistence.
    }
  }
}
