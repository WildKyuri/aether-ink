import { describe, expect, it, vi } from 'vitest';
import type { BlackboardFile, Stroke } from '../src/core/entities';
import type { IDrawingRepository, LoadedDrawing } from '../src/core/ports';
import { serialize, deserialize } from '../src/core/file-format';
import { DEFAULT_PRECISION_INK } from '../src/core/precision-ink';
import { DocumentStore, type RecoveryStore } from '../src/main/document-store';

function pen(id: string): Stroke {
  return {
    id,
    tool: 'pen',
    color: '#ffffff',
    size: 2,
    opacity: 1,
    points: [[0, 0, 0.5], [10, 10, 0.5]],
    hasPressure: true,
    timestamp: 1,
  };
}

function drawing(strokes: Stroke[]): BlackboardFile {
  return { version: 3, width: 800, height: 600, strokes, background: { color: 'transparent' } };
}

class MemoryRepository implements IDrawingRepository {
  content = serialize(drawing([]));
  writes = 0;
  readonly = false;

  async load(): Promise<LoadedDrawing> {
    const parsed = deserialize(this.content);
    return { ...parsed, content: this.content, readonly: this.readonly || parsed.readonly };
  }

  async save(_path: string, file: BlackboardFile, options?: { content?: string }): Promise<void> {
    this.writes++;
    this.content = options?.content ?? serialize(file);
  }

  async verify(_path: string, expected: string): Promise<boolean> {
    return this.content === expected;
  }

  async writeRaw(_path: string, content: string): Promise<void> {
    this.content = content;
  }

  async create(): Promise<string> {
    return '/virtual/doc.blackboard';
  }

  exists(): boolean {
    return true;
  }

  async ensureFolder(): Promise<void> {}
  async delete(): Promise<void> {}
  async rename(): Promise<void> {}
}

const path = '/virtual/doc.blackboard';

describe('DocumentStore', () => {
  it('debounces a commit and writes it exactly once per flush', async () => {
    const repo = new MemoryRepository();
    const store = new DocumentStore({ saveDelayMs: 1 });
    const handle = store.acquire(path, repo);
    const acquired = await handle;

    acquired.commit(drawing([pen('a')]));
    await store.flushPath(path);

    expect(repo.writes).toBe(1);
    expect(deserialize(repo.content).file.strokes.map((entry) => entry.id)).toEqual(['a']);
    acquired.release();
  });

  it('never overwrites a read-only document', async () => {
    const repo = new MemoryRepository();
    repo.readonly = true;
    const store = new DocumentStore({ saveDelayMs: 1 });
    const handle = await store.acquire(path, repo);

    expect(handle.isReadonly()).toBe(true);
    handle.commit(drawing([pen('a')]));
    await store.flushPath(path);

    expect(repo.writes).toBe(0);
    handle.release();
  });

  it('reports a conflict instead of overwriting an external edit', async () => {
    const repo = new MemoryRepository();
    const events: string[] = [];
    const store = new DocumentStore({
      saveDelayMs: 60_000,
      onEvent: (event) => events.push(event.kind),
    });
    const handle = await store.acquire(path, repo);
    handle.commit(drawing([pen('mine')]));

    repo.content = serialize(drawing([pen('theirs')]));
    const token = await store.beginReconcile(path);
    store.reconcile(path, repo.content, token ?? undefined);

    expect(events).toContain('reconcile-conflict');
    await store.flushPath(path);
    expect(deserialize(repo.content).file.strokes[0].id).toBe('theirs');
    handle.release();
  });

  it('loads a recovery snapshot read-only and only writes after confirmation', async () => {
    const repo = new MemoryRepository();
    repo.content = '';
    const recovered = { ...pen('recovered'), ink: { ...DEFAULT_PRECISION_INK, pressureCurve: 1.7 } };
    const recovery: RecoveryStore = {
      load: vi.fn(async () => ({ savedAt: 123, content: serialize(drawing([recovered])) })),
      save: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
      rename: vi.fn(async () => {}),
    };
    const store = new DocumentStore({ saveDelayMs: 1, recovery });
    const handle = await store.acquire(path, repo);

    expect(handle.isReadonly()).toBe(true);
    expect(handle.getRecovery()?.strokeCount).toBe(1);
    expect(repo.writes).toBe(0);

    handle.confirmRecovery();
    await store.flushPath(path);
    expect(handle.isReadonly()).toBe(false);
    expect(repo.writes).toBeGreaterThan(0);
    expect(deserialize(repo.content).file.strokes).toEqual([recovered]);
    handle.release();
  });
});
