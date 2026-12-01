import { DatabaseSync } from 'node:sqlite';
import {
  describeDurability,
  type LocalDb,
  type Row,
  type SqlStatement,
  type SqlValue,
} from '../types';

/** A test database can be closed, and says how many statements it was asked to run. */
export interface TestDb extends LocalDb {
  close(): void;
  /** Statements run so far, reads and writes: for the tests that count them. */
  readonly statements: { reads: number; writes: number };
}

/**
 * For unit tests only: real SQLite through Node's built-in module. In memory unless a file is
 * named. The store's SQL is tested against a real engine, not against a mock of one, and a
 * file on disk is how the tests kill a process in the middle of a write and open what is left.
 *
 * @param journal for a file: `wal` is what the desktop driver sets
 *   (`src-tauri/native/src/db.rs`) and the phone driver on iOS; `delete` is SQLite's own
 *   default, which the browser and Android keep.
 */
export function openTestDb(file = ':memory:', journal: 'wal' | 'delete' = 'wal'): TestDb {
  const database = new DatabaseSync(file);
  if (file !== ':memory:') {
    database.exec(`PRAGMA journal_mode = ${journal}`);
    database.exec('PRAGMA synchronous = FULL');
  }
  const pragma = (name: string): SqlValue | undefined =>
    (database.prepare(`PRAGMA ${name}`).get() as Row | undefined)?.[name];
  const statements = { reads: 0, writes: 0 };
  return {
    engine: 'SQLite (node:sqlite, pruebas)',
    persistent: file !== ':memory:',
    durability: describeDurability(pragma('journal_mode'), pragma('synchronous')),
    statements,
    query(sql: string, params: readonly SqlValue[] = []): Promise<Row[]> {
      statements.reads += 1;
      try {
        return Promise.resolve(database.prepare(sql).all(...params) as Row[]);
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    },
    batch(batch: readonly SqlStatement[]): Promise<void> {
      if (batch.length === 0) return Promise.resolve();
      statements.writes += batch.length;
      database.exec('BEGIN IMMEDIATE');
      try {
        for (const statement of batch) {
          database.prepare(statement.sql).run(...(statement.params ?? []));
        }
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
      return Promise.resolve();
    },
    close() {
      database.close();
    },
  };
}
