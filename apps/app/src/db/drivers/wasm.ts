import type { LocalDb, Row, SqlStatement, SqlValue } from '../types';
import type { WorkerRequest, WorkerResponse } from './wasm.worker';

interface Pending {
  resolve: (response: WorkerResponse) => void;
}

// Distributes Omit over the union, so each request keeps its own fields.
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

/** The browser: SQLite in WebAssembly, in a worker, stored in the Origin Private File System. */
export async function openWasmDb(): Promise<LocalDb> {
  const worker = new Worker(new URL('./wasm.worker.ts', import.meta.url), { type: 'module' });
  const pending = new Map<number, Pending>();
  let nextId = 1;

  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const waiting = pending.get(event.data.id);
    pending.delete(event.data.id);
    waiting?.resolve(event.data);
  };

  const call = (request: WithoutId<WorkerRequest>): Promise<WorkerResponse & { ok: true }> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, {
        resolve: (response) => {
          if (response.ok) resolve(response);
          else reject(new Error(response.error));
        },
      });
      worker.postMessage({ ...request, id });
    });

  const opened = await call({ op: 'open' });
  const persistent = opened.persistent === true;

  return {
    engine: `SQLite ${opened.version ?? ''} (WebAssembly, ${persistent ? 'OPFS' : 'solo en memoria'})`,
    persistent,
    durability: opened.durability ?? '?',
    async query(sql: string, params: readonly SqlValue[] = []): Promise<Row[]> {
      return (await call({ op: 'query', sql, params })).rows ?? [];
    },
    async batch(statements: readonly SqlStatement[]): Promise<void> {
      await call({ op: 'batch', statements });
    },
  };
}
