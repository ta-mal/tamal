/// <reference lib="webworker" />
import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm';
import { describeDurability, type Row, type SqlStatement, type SqlValue } from '../types';

/**
 * SQLite compiled to WebAssembly (the SQLite project's own build), in a worker.
 *
 * The file lives in the browser's Origin Private File System through the "opfs-sahpool" VFS,
 * which needs no special HTTP headers. Its limit: one tab at a time owns the database. A
 * second tab, or a browser without OPFS, gets a database in memory that is gone on reload.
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
      version?: string;
      durability?: string;
    }
  | { id: number; ok: false; error: string };

let db: Database | undefined;

interface Opened {
  persistent: boolean;
  version: string;
  durability: string;
}

/** SQLite's own defaults here, a rollback journal and `synchronous` FULL, are kept. */
function durabilityOf(database: Database): string {
  const pragma = (name: string) => database.selectValue(`PRAGMA ${name}`) as SqlValue | undefined;
  return describeDurability(pragma('journal_mode'), pragma('synchronous'));
}

/**
 * How long the file is waited for before settling for memory. A page that was just reloaded
 * finds the file still held by the page it replaces, for a moment (#141: on a paired device
 * that moment must not turn into "this device lost its data").
 */
const OPFS_TRIES = 6;
const OPFS_WAIT_MS = 150;

/**
 * How the file is asked for (#141 found both by reloading a paired device):
 *
 * - `preserveOnInitFailure`: when the file cannot be had (another tab holds it, or the page
 *   this one replaces has not let go yet), SQLite's default is to REMOVE the pool, which
 *   deletes the database of the tab that does hold it as soon as that tab lets go. Never.
 * - `forceReinitIfPreviouslyFailed`: a try that failed is not remembered as the answer, so
 *   trying again a moment later can work. The option exists in this build (index.mjs) and is
 *   missing from its type declarations, hence the wider type here.
 */
const OPFS_POOL = {
  name: 'tamal',
  preserveOnInitFailure: true,
  forceReinitIfPreviouslyFailed: true,
} as const satisfies { name: string; preserveOnInitFailure: boolean } & Record<string, unknown>;

async function open(): Promise<Opened> {
  const sqlite3 = await sqlite3InitModule();
  const version = sqlite3.version.libVersion;
  // Without the Origin Private File System there is nothing to wait for.
  const hasOpfs = 'storage' in navigator && typeof navigator.storage.getDirectory === 'function';
  for (let attempt = 1; hasOpfs && attempt <= OPFS_TRIES; attempt += 1) {
    try {
      const pool = await sqlite3.installOpfsSAHPoolVfs(OPFS_POOL);
      db = new pool.OpfsSAHPoolDb('/tamal.db');
      return { persistent: true, version, durability: durabilityOf(db) };
    } catch {
      if (attempt < OPFS_TRIES) await new Promise((resolve) => setTimeout(resolve, OPFS_WAIT_MS));
    }
  }
  db = new sqlite3.oo1.DB(':memory:');
  return { persistent: false, version, durability: durabilityOf(db) };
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
