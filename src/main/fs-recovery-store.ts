import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { deserialize } from '../core/file-format';

export interface RecoverySnapshot {
  content: string;
  savedAt: number;
}

interface RecoveryRecord {
  version: 1;
  path: string;
  savedAt: number;
  content: string;
}

/** Two slots per document: a crash while rewriting one leaves the other valid. */
const SLOT_COUNT = 2;

/** Stable, filesystem-safe identifier for a drawing path. */
export function recoveryKey(path: string): string {
  return createHash('sha1').update(path).digest('hex').slice(0, 16);
}

function isRecoveryRecord(value: unknown, path: string): value is RecoveryRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<RecoveryRecord>;
  return record.version === 1 &&
    record.path === path &&
    typeof record.content === 'string' &&
    typeof record.savedAt === 'number' &&
    Number.isFinite(record.savedAt);
}

async function exists(path: string): Promise<boolean> {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Bounded, crash-safe snapshots of the last verified drawing content. They live outside the
 * drawings folder, so a half-written copy can never be mistaken for a document. Each document
 * keeps exactly two slots and writes alternate, so an interrupted snapshot cannot destroy the
 * previous good copy.
 */
export class FsRecoveryStore {
  private ready: Promise<void> | null = null;
  private cursor = new Map<string, number>();

  constructor(
    private readonly baseDir: string,
    private readonly now: () => number = Date.now,
  ) {}

  private slotPath(path: string, slot: number, conflict: boolean): string {
    const suffix = conflict ? '.conflict' : '';
    return join(this.baseDir, `${recoveryKey(path)}.${slot}${suffix}.json`);
  }

  private ensureDir(): Promise<void> {
    if (!this.ready) {
      this.ready = mkdir(this.baseDir, { recursive: true }).then(
        () => undefined,
        (error) => {
          // Retry on the next save; a missing recovery folder must never block the real write.
          this.ready = null;
          throw error;
        },
      );
    }
    return this.ready;
  }

  async save(path: string, content: string, conflict = false): Promise<void> {
    await this.ensureDir();
    const key = conflict ? `${path}\0conflict` : path;
    const slot = this.cursor.get(key) ?? 0;
    this.cursor.set(key, (slot + 1) % SLOT_COUNT);
    const record: RecoveryRecord = { version: 1, path, savedAt: this.now(), content };
    await writeFile(this.slotPath(path, slot, conflict), JSON.stringify(record), 'utf8');
  }

  async load(path: string, conflict = false): Promise<RecoverySnapshot | null> {
    let newest: RecoverySnapshot | null = null;
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const target = this.slotPath(path, slot, conflict);
      try {
        if (!(await exists(target))) continue;
        const parsed: unknown = JSON.parse(await readFile(target, 'utf8'));
        if (!isRecoveryRecord(parsed, path)) continue;
        if (deserialize(parsed.content).readonly) continue;
        if (!newest || parsed.savedAt > newest.savedAt) {
          newest = { content: parsed.content, savedAt: parsed.savedAt };
        }
      } catch {
        // A truncated slot is ignored; the other slot (or the next write) still protects us.
      }
    }
    return newest;
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    if (oldPath === newPath) return;
    for (const conflict of [false, true]) {
      const snapshot = await this.load(oldPath, conflict);
      if (snapshot) await this.save(newPath, snapshot.content, conflict);
    }
    await this.remove(oldPath);
  }

  async remove(path: string): Promise<void> {
    this.cursor.delete(path);
    for (const conflict of [false, true]) {
      for (let slot = 0; slot < SLOT_COUNT; slot++) {
        try {
          await unlink(this.slotPath(path, slot, conflict));
        } catch {
          // Best effort: an orphaned snapshot is inert and bounded.
        }
      }
    }
  }
}
