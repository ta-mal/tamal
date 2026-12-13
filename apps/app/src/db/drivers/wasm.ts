import type { LocalDb, Row, SqlStatement, SqlValue } from '../types';
import type { WorkerRequest, WorkerResponse } from './wasm.worker';

// Distributes Omit over the union, so each request keeps its own fields.
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

/** The browser: SQLite in WebAssembly, in a worker, stored in the Origin Private File System. */
export async function openWasmDb(): Promise<LocalDb> {
  const worker = new Worker(new URL('./wasm.worker.ts', import.meta.url), { type: 'module' });
  const pending = new Map<number, (response: WorkerResponse) => void>();
  let nextId = 1;
  let broken: Error | null = null;

  /** From now on every call fails: the ones waiting, and every one after. */
  // TODO: #675 after a crash, end the worker and let local/store.ts open the database again.
  const breakAll = (message: string) => {
    broken = new Error(message);
    for (const answer of pending.values()) answer({ id: 0, ok: false, error: message });
    pending.clear();
  };

  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const waiting = pending.get(event.data.id);
    pending.delete(event.data.id);
    waiting?.(event.data);
  };
  worker.onerror = (event) => {
    event.preventDefault();
    breakAll(`The database worker failed: ${event.message}`);
  };
  // An answer the browser could not copy back: no call may wait for it forever.
  worker.onmessageerror = () => {
    breakAll('The database worker sent an answer that could not be read.');
  };

  const call = (request: WithoutId<WorkerRequest>): Promise<WorkerResponse & { ok: true }> =>
    new Promise((resolve, reject) => {
      if (broken) {
        reject(broken);
        return;
      }
      const id = nextId++;
      pending.set(id, (response) => {
        if (response.ok) resolve(response);
        else reject(new Error(response.error));
      });
      worker.postMessage({ ...request, id });
    });

  const close = () => {
    breakAll('The database is closed.');
    worker.terminate();
  };

  let opened;
  try {
    opened = await call({ op: 'open' });
  } catch (error) {
    close();
    throw error;
  }
  const persistent = opened.persistent === true;
  return {
    engine: `SQLite ${opened.version ?? ''} (WebAssembly, ${persistent ? 'OPFS' : 'memoria'})`,
    persistent,
    async query(sql: string, params: readonly SqlValue[] = []): Promise<Row[]> {
      return (await call({ op: 'query', sql, params })).rows ?? [];
    },
    async batch(statements: readonly SqlStatement[]): Promise<void> {
      await call({ op: 'batch', statements });
    },
    close,
  };
}
