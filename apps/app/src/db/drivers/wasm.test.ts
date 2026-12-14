import { afterEach, describe, expect, it, vi } from 'vitest';
import { openWasmDb } from './wasm';
import type { WorkerRequest } from './wasm.worker';

/** A worker that answers `open` and lets the test make it crash (#675). */
class FakeWorker {
  static last: FakeWorker | null = null;
  /** What `open` answers with. */
  static opened: Record<string, unknown> = { persistent: true, version: '3' };
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string; preventDefault: () => void }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;

  constructor() {
    FakeWorker.last = this;
  }

  postMessage(request: WorkerRequest): void {
    if (request.op === 'open') {
      queueMicrotask(() =>
        this.onmessage?.({ data: { id: request.id, ok: true, ...FakeWorker.opened } }),
      );
    }
    // Anything else waits: the crash must answer it.
  }

  terminate(): void {
    this.terminated = true;
  }

  crash(): void {
    this.onerror?.({ message: 'out of memory', preventDefault: () => undefined });
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeWorker.last = null;
  FakeWorker.opened = { persistent: true, version: '3' };
});

describe('the browser driver says when a file it cannot reach may exist (#695)', () => {
  it('memory in a browser that has the file system: the file is out of reach', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    FakeWorker.opened = { persistent: false, fileOutOfReach: true, version: '3' };
    const db = await openWasmDb({});
    expect(db.persistent).toBe(false);
    expect(db.fileOutOfReach).toBe(true);
  });

  it('a file in use, or no file system at all: nothing out of reach', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    expect((await openWasmDb({})).fileOutOfReach).toBe(false);
    FakeWorker.opened = { persistent: false, version: '3' };
    expect((await openWasmDb({})).fileOutOfReach).toBe(false);
  });
});

describe('the browser driver when its worker crashes (#675)', () => {
  for (const how of ['onerror', 'onmessageerror'] as const) {
    it(`${how}: fails the call waiting, ends the worker and says so`, async () => {
      vi.stubGlobal('Worker', FakeWorker);
      const crashed = vi.fn();
      const db = await openWasmDb({ onCrash: crashed });
      const worker = FakeWorker.last;
      if (worker === null) throw new Error('No worker was made.');
      const waiting = db.query('SELECT 1');
      if (how === 'onerror') worker.crash();
      else worker.onmessageerror?.();
      await expect(waiting).rejects.toThrow(/worker/);
      await expect(db.query('SELECT 1')).rejects.toThrow(/worker/);
      expect(worker.terminated).toBe(true);
      expect(crashed).toHaveBeenCalledTimes(1);
    });
  }

  it('a closed database is not a crash', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const crashed = vi.fn();
    const db = await openWasmDb({ onCrash: crashed });
    db.close();
    expect(FakeWorker.last?.terminated).toBe(true);
    expect(crashed).not.toHaveBeenCalled();
  });
});
