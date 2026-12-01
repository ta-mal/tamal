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

async function open(): Promise<Opened> {
  const sqlite3 = await sqlite3InitModule();
  const version = sqlite3.version.libVersion;
  try {
    const pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'tamal' });
    db = new pool.OpfsSAHPoolDb('/tamal.db');
    return { persistent: true, version, durability: durabilityOf(db) };
  } catch {
    db = new sqlite3.oo1.DB(':memory:');
    return { persistent: false, version, durability: durabilityOf(db) };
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
