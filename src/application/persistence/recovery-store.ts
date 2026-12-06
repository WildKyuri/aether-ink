import type { DataAdapter } from 'obsidian';
import { deserialize } from '../file-format';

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

/** Stable, filesystem-safe identifier for a vault path. */
export function recoveryKey(path: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) {
    hash ^= path.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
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

/**
 * Bounded, crash-safe snapshots of the last verified drawing content.
 *
 * They live in the plugin's own data directory (not in the vault tree), so Obsidian Sync,
 * the file explorer and the Blackboard folder never see them. Each document keeps exactly two
 * slots and writes alternate, so an interrupted snapshot write cannot destroy the previous
 * good copy.
 */
export class RecoveryStore {
  private ready: Promise<void> | null = null;
  private cursor = new Map<string, number>();

  constructor(
    private readonly adapter: DataAdapter,
    private readonly baseDir: string,
    private readonly now: () => number = Date.now,
  ) {}

  private slotPath(path: string, slot: number, conflict = false): string {
    return `${this.baseDir}/${recoveryKey(path)}${conflict ? '.conflict' : ''}.${slot}.json`;
  }

  private ensureDir(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        if (!(await this.adapter.exists(this.baseDir))) {
          await this.adapter.mkdir(this.baseDir);
        }
      })().catch((error) => {
        // Retry on the next save; a missing recovery folder must never block the real write.
        this.ready = null;
        throw error;
      });
    }
    return this.ready;
  }

  async save(path: string, content: string, conflict = false): Promise<void> {
    await this.ensureDir();
    const key = conflict ? `${path}\0conflict` : path;
    const slot = this.cursor.get(key) ?? 0;
    this.cursor.set(key, (slot + 1) % SLOT_COUNT);
    const record: RecoveryRecord = {
      version: 1,
      path,
      savedAt: this.now(),
      content,
    };
    await this.adapter.write(this.slotPath(path, slot, conflict), JSON.stringify(record));
  }

  async load(path: string, conflict = false): Promise<RecoverySnapshot | null> {
    let newest: RecoverySnapshot | null = null;
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const target = this.slotPath(path, slot, conflict);
      try {
        if (!(await this.adapter.exists(target))) continue;
        const raw = await this.adapter.read(target);
        const parsed: unknown = JSON.parse(raw);
        if (!isRecoveryRecord(parsed, path)) continue;
        const decoded = deserialize(parsed.content);
        if (decoded.readonly) continue;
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
    try {
      const snapshot = await this.load(oldPath);
      if (snapshot) await this.save(newPath, snapshot.content);
    } finally {
      await this.remove(oldPath);
    }
  }

  async remove(path: string): Promise<void> {
    this.cursor.delete(path);
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const target = this.slotPath(path, slot);
      try {
        if (await this.adapter.exists(target)) await this.adapter.remove(target);
      } catch {
        // Best effort: an orphaned snapshot is inert and bounded.
      }
    }
  }
}
