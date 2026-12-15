/// <reference lib="webworker" />
import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm';
import type { Row, SqlStatement, SqlValue } from '../types';

/**
 * SQLite compiled to WebAssembly (the SQLite project's own build), in a worker.
 *
 * The file lives in the browser's Origin Private File System through the "opfs-sahpool" VFS,
 * which needs no special HTTP headers. Its limit: one tab at a time owns the database. A second
 * tab, or a browser without OPFS, gets a database in memory that is gone on reload, and says so
 * (`persistent: false`). SQLite's own defaults are kept: a rollback journal and `synchronous`
 * FULL, so a confirmed transaction is on the disk and a cut one is undone whole.
 */

export type WorkerRequest =
  | { id: number; op: 'open' }
  | { id: number; op: 'query'; sql: string; params: readonly SqlValue[] }
  | { id: number; op: 'batch'; statements: readonly SqlStatement[] };

export type WorkerResponse =
  | {
      id: number;
      ok: true;
      rows?: Row[];
      persistent?: boolean;
      fileOutOfReach?: boolean;
      version?: string;
    }
  | { id: number; ok: false; error: string };

let db: Database | undefined;

/**
 * Tries to own the file a few times before settling for memory: right after a reload, the old
 * page's worker may still hold it for a moment.
 */
const OPFS_TRIES_MS = [0, 250, 500, 1000, 2000] as const;
/** The files the pool always keeps: the database, its journal, and room for the library's own. */
const MIN_POOL_FILES = 6;
/**
 * Without `forceReinitIfPreviouslyFailed` the library answers a retry with its first failure.
 * The option is in its code (3.54.1) but not in its type declarations.
 *
 * `preserveOnInitFailure` is the one that protects the data (#892): by default a try that fails
 * (the old page still holds one of the files) deletes the whole folder of the pool, and with it
 * the database, its journal and every sale not yet sent. Kept, the next try finds all of it.
 */
const REINIT = {
  name: 'tamal',
  forceReinitIfPreviouslyFailed: true,
  preserveOnInitFailure: true,
} as { name: string };

async function open(): Promise<{
  persistent: boolean;
  fileOutOfReach?: boolean;
  version: string;
}> {
  const sqlite3 = await sqlite3InitModule();
  const version = sqlite3.version.libVersion;
  for (const wait of OPFS_TRIES_MS) {
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      const pool = await sqlite3.installOpfsSAHPoolVfs(REINIT);
      // The library creates its files only when the folder is empty, one at a time: a page cut
      // off in the middle leaves a pool of one or two, and the journal then finds no free file
      // ("pool is full": SQLITE_CANTOPEN, #892).
      await pool.reserveMinimumCapacity(MIN_POOL_FILES);
      db = new pool.OpfsSAHPoolDb('/tamal.db');
      return { persistent: true, version };
    } catch {
      // Tried again below, then memory.
    }
  }
  db = new sqlite3.oo1.DB(':memory:');
  return { persistent: false, fileOutOfReach: await fileExists(), version };
}

/** The folder the pool keeps its file in: the library names it after the pool (#695). */
const POOL_FOLDER = `.${REINIT.name}`;

/**
 * True when the browser's private file system already holds the pool's folder, so a file this
 * worker could not open exists (#695). Never creates it; any failure means nothing to empty.
 */
async function fileExists(): Promise<boolean> {
  try {
    const root = await navigator.storage.getDirectory();
    await root.getDirectoryHandle(POOL_FOLDER);
    return true;
  } catch {
    return false;
  }
}

function handle(request: WorkerRequest, database: Database): Row[] | undefined {
  if (request.op === 'query') {
    return database.exec({
      sql: request.sql,
      bind: [...request.params],
      rowMode: 'object',
      returnValue: 'resultRows',
    }) as Row[];
  }
  if (request.op === 'batch') {
    // One transaction: e2e/local-db-batch.spec.ts checks a failing statement leaves nothing.
    database.transaction(() => {
      for (const statement of request.statements) {
        database.exec({ sql: statement.sql, bind: [...(statement.params ?? [])] });
      }
    });
  }
  return undefined;
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  const reply = (response: WorkerResponse) => {
    self.postMessage(response);
  };
  const fail = (error: unknown) => {
    reply({
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  };
  if (request.op === 'open') {
    open().then((info) => {
      reply({ id: request.id, ok: true, ...info });
    }, fail);
    return;
  }
  try {
    if (!db) throw new Error('The database is not open.');
    const rows = handle(request, db);
    reply(rows ? { id: request.id, ok: true, rows } : { id: request.id, ok: true });
  } catch (error) {
    fail(error);
  }
};
