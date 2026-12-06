import { describe, it, expect, vi } from 'vitest';
import { DocumentStore } from '../src/application/document-store';
import { RecoveryStore } from '../src/application/persistence/recovery-store';
import { serialize } from '../src/application/file-format';
import { MissingDocumentError } from '../src/domain/ports';
import type { IDrawingRepository } from '../src/domain/ports';
import type { BlackboardFile, Stroke } from '../src/domain/entities';

function stroke(id: string): Stroke {
  return {
    id,
    tool: 'pen',
    color: '#fff',
    size: 2,
    opacity: 1,
    points: [[0, 0, 0.5]],
    hasPressure: false,
    timestamp: 0,
  };
}

function file(strokes: Stroke[]): BlackboardFile {
  return { version: 3, width: 800, height: 600, strokes, background: { color: 'transparent' } };
}

function ids(handle: { getStrokes(): Stroke[] }): string[] {
  return handle.getStrokes().map((s) => s.id);
}

interface MockRepo extends IDrawingRepository {
  load: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
}

function mockRepo(initial: BlackboardFile, extra: Record<string, unknown> = {}): MockRepo {
  return {
    load: vi.fn().mockResolvedValue({ file: initial, warnings: [], readonly: false }),
    save: vi.fn().mockResolvedValue(undefined),
    writeRaw: vi.fn().mockResolvedValue(undefined),
    create: vi.fn().mockResolvedValue(''),
    exists: vi.fn().mockReturnValue(true),
    ensureFolder: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
    rename: vi.fn().mockResolvedValue(undefined),
    ...extra,
  } as unknown as MockRepo;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function memoryAdapter() {
  const files = new Map<string, string>();
  return {
    files,
    exists: vi.fn(async (path: string) => files.has(path)),
    mkdir: vi.fn(async () => undefined),
    write: vi.fn(async (path: string, content: string) => { files.set(path, content); }),
    read: vi.fn(async (path: string) => {
      const value = files.get(path);
      if (value === undefined) throw new Error(`ENOENT: ${path}`);
      return value;
    }),
    remove: vi.fn(async (path: string) => { files.delete(path); }),
  };
}

describe('DocumentStore persistence integrity', () => {
  it('deduplicates concurrent acquires so one path never gets two entries', async () => {
    const repo = mockRepo(file([stroke('a')]));
    const store = new DocumentStore({ saveDelayMs: 0 });

    const [first, second] = await Promise.all([
      store.acquire('Same.blackboard', repo),
      store.acquire('Same.blackboard', repo),
    ]);

    expect(repo.load).toHaveBeenCalledTimes(1);
    expect(ids(first)).toEqual(['a']);
    expect(ids(second)).toEqual(['a']);
  });

  it('keeps the entry alive while a write is in flight, so a re-open cannot read stale bytes', async () => {
    const gate = deferred();
    const repo = mockRepo(file([stroke('a')]), { save: vi.fn(() => gate.promise) });
    const store = new DocumentStore({ saveDelayMs: 0 });
    const first = await store.acquire('Race.blackboard', repo);

    first.commit(file([stroke('a'), stroke('b')]));
    await tick(); // debounce fired; repo.save is now pending
    expect(repo.save).toHaveBeenCalledTimes(1);

    first.release(); // last surface closes while the write is still in flight
    const reopened = await store.acquire('Race.blackboard', repo);

    // The reopened surface must see the canonical document, not the older bytes on disk.
    expect(repo.load).toHaveBeenCalledTimes(1);
    expect(ids(reopened)).toEqual(['a', 'b']);

    gate.resolve();
    await store.flushAll();
    expect((repo.save.mock.calls[0][1] as BlackboardFile).strokes.map((s) => s.id))
      .toEqual(['a', 'b']);
  });

  it('writes revisions strictly in order and coalesces the ones queued during a save', async () => {
    const gates = [deferred(), deferred()];
    let call = 0;
    const repo = mockRepo(file([stroke('a')]), {
      save: vi.fn(() => gates[Math.min(call++, gates.length - 1)].promise),
    });
    const store = new DocumentStore({ saveDelayMs: 0 });
    const handle = await store.acquire('Order.blackboard', repo);

    handle.commit(file([stroke('v1')]));
    await tick();
    handle.commit(file([stroke('v2')]));
    handle.commit(file([stroke('v3')]));

    expect(repo.save).toHaveBeenCalledTimes(1);
    expect((repo.save.mock.calls[0][1] as BlackboardFile).strokes[0].id).toBe('v1');

    gates[0].resolve();
    await tick();
    expect(repo.save).toHaveBeenCalledTimes(2);
    // The two commits made during the first write collapse into one write with the newest state.
    expect((repo.save.mock.calls[1][1] as BlackboardFile).strokes[0].id).toBe('v3');

    gates[1].resolve();
    await tick();
    expect(repo.save).toHaveBeenCalledTimes(2);
    await store.flushAll();
    // The flush adds one readback checkpoint for the latest revision; it does not reorder it.
    expect(repo.save).toHaveBeenCalledTimes(3);
  });

  it('never asks the repository to create a missing file', async () => {
    const repo = mockRepo(file([stroke('a')]));
    const store = new DocumentStore({ saveDelayMs: 0 });
    const handle = await store.acquire('Gone.blackboard', repo);

    handle.commit(file([stroke('a'), stroke('b')]));
    await tick();

    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(repo.save.mock.calls[0][2]).toMatchObject({ create: false });
  });

  it('does not resurrect a deleted file and reports a terminal failure instead of looping', async () => {
    vi.useFakeTimers();
    try {
      const repo = mockRepo(file([stroke('a')]), {
        save: vi.fn().mockRejectedValue(new MissingDocumentError('Gone.blackboard')),
      });
      const events: string[] = [];
      const store = new DocumentStore({
        saveDelayMs: 0,
        onEvent: (event) => events.push(event.kind),
      });
      const handle = await store.acquire('Gone.blackboard', repo);

      handle.commit(file([stroke('a'), stroke('b')]));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(events).toContain('save-failed');
      expect(repo.save.mock.calls.length).toBeGreaterThan(0);
      expect(repo.save.mock.calls.length).toBeLessThanOrEqual(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rebinds first on rename and writes the pending revision only to the new path', async () => {
    const repo = mockRepo(file([stroke('a')]));
    const store = new DocumentStore({ saveDelayMs: 10_000 });
    const handle = await store.acquire('Old.blackboard', repo);

    handle.commit(file([stroke('a'), stroke('b')]));
    await store.rename('Old.blackboard', 'New.blackboard');

    expect(handle.getPath()).toBe('New.blackboard');
    expect(repo.save.mock.calls[0][0]).toBe('New.blackboard');
    expect(repo.save.mock.calls.some((call) => call[0] === 'Old.blackboard')).toBe(false);
    const writesBefore = repo.save.mock.calls.length;

    handle.commit(file([stroke('a'), stroke('c')]));
    await store.flushAll();

    expect(repo.save.mock.calls.length).toBe(writesBefore + 1);
    expect(repo.save.mock.calls.at(-1)![0]).toBe('New.blackboard');
    expect((repo.save.mock.calls.at(-1)![1] as BlackboardFile).strokes[1].id).toBe('c');
  });

  it('retries immediately at the new path when rename races an in-flight old-path write', async () => {
    const oldWrite = deferred();
    const newWrite = deferred();
    const repo = mockRepo(file([stroke('a')]), {
      save: vi.fn((path: string) => path === 'Old.blackboard' ? oldWrite.promise : newWrite.promise),
    });
    const store = new DocumentStore({ saveDelayMs: 0 });
    const handle = await store.acquire('Old.blackboard', repo);
    handle.commit(file([stroke('latest')]));
    await tick();

    const renaming = store.rename('Old.blackboard', 'New.blackboard');
    oldWrite.reject(new MissingDocumentError('Old.blackboard'));
    await tick();

    expect(repo.save.mock.calls.map((call) => call[0])).toEqual([
      'Old.blackboard',
      'New.blackboard',
    ]);
    newWrite.resolve();
    await renaming;
    expect(handle.getPath()).toBe('New.blackboard');
  });

  it('ignores an empty external read instead of wiping a non-empty document', async () => {
    const repo = mockRepo(file([stroke('a')]));
    const store = new DocumentStore({ saveDelayMs: 0 });
    const handle = await store.acquire('Draw.blackboard', repo);

    store.reconcile('Draw.blackboard', '');
    store.reconcile('Draw.blackboard', '   \n');

    expect(ids(handle)).toEqual(['a']);
  });

  it('ignores unreadable external content instead of replacing the document', async () => {
    const repo = mockRepo(file([stroke('a')]));
    const store = new DocumentStore({ saveDelayMs: 0 });
    const handle = await store.acquire('Draw.blackboard', repo);

    store.reconcile('Draw.blackboard', '{ truncated');
    store.reconcile('Draw.blackboard', '{"version":3,"strokes":[{"bad":true}]}');

    expect(ids(handle)).toEqual(['a']);
  });

  it('orders concurrent external reads by token so a slow earlier read cannot revert newer bytes', async () => {
    const repo = mockRepo(file([stroke('a')]));
    const store = new DocumentStore({ saveDelayMs: 0 });
    const handle = await store.acquire('Draw.blackboard', repo);

    store.reconcile('Draw.blackboard', serialize(file([stroke('newest')])), 3);
    store.reconcile('Draw.blackboard', serialize(file([stroke('stale')])), 2);

    expect(ids(handle)).toEqual(['newest']);
  });

  it('does not overwrite unsaved local strokes with an external edit', async () => {
    const repo = mockRepo(file([stroke('a')]));
    const store = new DocumentStore({ saveDelayMs: 10_000 });
    const handle = await store.acquire('Conflict.blackboard', repo);

    handle.commit(file([stroke('local')]));
    store.reconcile('Conflict.blackboard', serialize(file([stroke('external')])));

    expect(ids(handle)).toEqual(['local']);
  });

  it('ignores the disk baseline and an in-flight write echo while a sibling has newer strokes', async () => {
    const initial = file([stroke('disk')]);
    const disk = serialize(initial).replace(/,/g, ', ');
    const gate = deferred();
    const repo = mockRepo(initial, {
      load: vi.fn().mockResolvedValue({ file: initial, content: disk, warnings: [], readonly: false }),
      save: vi.fn().mockImplementationOnce(() => gate.promise),
    });
    const onEvent = vi.fn();
    const store = new DocumentStore({ saveDelayMs: 0, onEvent });
    const first = await store.acquire('Echo.blackboard', repo);
    const sibling = await store.acquire('Echo.blackboard', repo);
    const saving = file([stroke('saving')]);
    first.commit(saving);
    await tick();
    sibling.commit(file([stroke('newer')]));
    store.reconcile('Echo.blackboard', disk);
    store.reconcile('Echo.blackboard', serialize(saving));
    expect(onEvent).not.toHaveBeenCalled();
    expect(ids(first)).toEqual(['newer']);
    gate.resolve();
    await store.flushAll();
  });

  it('asks for a fresh read when a delayed event spans a write, but accepts a genuine external rollback', async () => {
    const initial = file([stroke('original')]);
    const repo = mockRepo(initial);
    const store = new DocumentStore({ saveDelayMs: 10_000 });
    const path = 'Delayed.blackboard';
    const handle = await store.acquire(path, repo);
    handle.commit(file([stroke('new')]));
    const token = (await store.beginReconcile(path))!;
    await store.flushAll();
    expect(store.reconcile(path, serialize(initial), token)).toBe('reread');
    expect(ids(handle)).toEqual(['new']);
    store.reconcile(path, serialize(initial), (await store.beginReconcile(path))!);
    expect(ids(handle)).toEqual(['original']);
  });

  it('checkpoints a real conflict without writing over disk, even after closing and reopening', async () => {
    const recovery = new RecoveryStore(memoryAdapter() as any, 'recovery');
    const repo = mockRepo(file([stroke('disk')]));
    const onEvent = vi.fn();
    const store = new DocumentStore({ saveDelayMs: 10_000, recovery, onEvent });
    const path = 'Conflict.blackboard';
    const handle = await store.acquire(path, repo);
    const local = file([stroke('local')]);
    const external = serialize(file([stroke('external')]));
    handle.commit(local);
    store.reconcile(path, external);
    store.reconcile(path, external);
    handle.release();
    await store.flushAll();
    expect(repo.save).not.toHaveBeenCalled();
    expect(onEvent).toHaveBeenCalledExactlyOnceWith({ kind: 'reconcile-conflict', path });
    expect((await recovery.load(path, true))?.content).toBe(serialize(local));
    expect(await recovery.load(path)).toBeNull();
    const reopened = await store.acquire(path, repo);
    expect(ids(reopened)).toEqual(['local']);
    await store.flushAll();
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('flushAll resolves only after the write it forced has settled', async () => {
    const gate = deferred();
    const repo = mockRepo(file([stroke('a')]), { save: vi.fn(() => gate.promise) });
    const store = new DocumentStore({ saveDelayMs: 10_000 });
    const handle = await store.acquire('Flush.blackboard', repo);
    handle.commit(file([stroke('a'), stroke('b')]));

    let flushed = false;
    const flushing = store.flushAll().then(() => { flushed = true; });
    await tick();
    expect(flushed).toBe(false);

    gate.resolve();
    await flushing;
    expect(flushed).toBe(true);
  });

  it('does not lose a forced checkpoint requested while another write is active', async () => {
    const first = deferred();
    const second = deferred();
    let saveCall = 0;
    const verify = vi.fn().mockResolvedValue(true);
    const repo = mockRepo(file([stroke('a')]), {
      save: vi.fn(() => (saveCall++ === 0 ? first.promise : second.promise)),
      verify,
    });
    const store = new DocumentStore({ saveDelayMs: 0 });
    const handle = await store.acquire('Suspend.blackboard', repo);
    handle.commit(file([stroke('latest')]));
    await tick();

    const flushing = store.flushAll();
    first.resolve();
    await tick();

    expect(repo.save).toHaveBeenCalledTimes(2);
    second.resolve();
    await flushing;
    expect(verify).toHaveBeenCalled();
  });

  it('reads a forced checkpoint back and reports a byte mismatch without overwriting again', async () => {
    const initial = file([stroke('a')]);
    const verify = vi.fn().mockResolvedValue(false);
    const repo = mockRepo(initial, { verify });
    const events: string[] = [];
    const store = new DocumentStore({
      saveDelayMs: 10_000,
      onEvent: (event) => events.push(event.kind),
    });
    const handle = await store.acquire('Verify.blackboard', repo);
    handle.commit(file([stroke('local')]));

    await store.flushAll();

    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledWith('Verify.blackboard', serialize(file([stroke('local')])));
    expect(events).toContain('save-failed');
  });

  it('refuses to write a document whose on-disk copy is unreadable', async () => {
    const repo = mockRepo(file([]), {
      load: vi.fn().mockResolvedValue({
        file: file([]),
        warnings: ['Invalid JSON'],
        readonly: true,
      }),
    });
    const store = new DocumentStore({ saveDelayMs: 0 });
    const handle = await store.acquire('Broken.blackboard', repo);

    expect(handle.isReadonly()).toBe(true);
    handle.commit(file([stroke('x')]));
    await store.flushAll();

    expect(repo.save).not.toHaveBeenCalled();
  });

  it('recovers the last valid snapshot read-only until the user confirms it', async () => {
    const adapter = memoryAdapter();
    const now = 1_700_000_000_000;
    const recovery = new RecoveryStore(adapter as any, '.obsidian/plugins/blackboard/recovery', () => now);
    const good = serialize(file([stroke('saved-1'), stroke('saved-2')]));
    await recovery.save('Recovered.blackboard', good);

    const repo = mockRepo(file([]), {
      load: vi.fn().mockResolvedValue({ file: file([]), warnings: [], readonly: false, content: '', empty: true }),
    });
    const store = new DocumentStore({ saveDelayMs: 0, recovery, now: () => now });
    const handle = await store.acquire('Recovered.blackboard', repo);

    expect(handle.isReadonly()).toBe(true);
    expect(ids(handle)).toEqual(['saved-1', 'saved-2']);
    expect(handle.getRecovery()?.strokeCount).toBe(2);

    handle.commit(file([stroke('edit')]));
    await store.flushAll();
    expect(repo.save).not.toHaveBeenCalled(); // still read-only

    handle.confirmRecovery();
    await store.flushAll();

    expect(repo.save).toHaveBeenCalledTimes(1);
    expect((repo.save.mock.calls[0][1] as BlackboardFile).strokes.map((s) => s.id))
      .toEqual(['saved-1', 'saved-2']);
  });

  it('does not replace a document with a snapshot when the disk copy is readable', async () => {
    const adapter = memoryAdapter();
    const recovery = new RecoveryStore(adapter as any, 'recovery');
    await recovery.save('Fresh.blackboard', serialize(file([stroke('old-snapshot')])));
    const repo = mockRepo(file([stroke('disk')]));
    const store = new DocumentStore({ saveDelayMs: 0, recovery });
    const handle = await store.acquire('Fresh.blackboard', repo);

    expect(handle.isReadonly()).toBe(false);
    expect(ids(handle)).toEqual(['disk']);
  });
});
