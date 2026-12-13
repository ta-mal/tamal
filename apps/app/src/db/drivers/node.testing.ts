import { DatabaseSync } from 'node:sqlite';
import type { LocalDb, Row, SqlStatement, SqlValue } from '../types';

/** A test database can be closed, and says how many statements it was asked to run. */
export interface TestDb extends LocalDb {
  close(): void;
  readonly statements: { reads: number; writes: number };
}

/**
 * For unit tests only: real SQLite through Node's built-in module, so the store's SQL is tested
 * against a real engine and not a mock of one. In memory unless a file is named; a file is how
 * the kill test stops a process in the middle of a write and opens what is left.
 *
 * @param journal for a file: `delete` is SQLite's own default, which the browser keeps; `wal`
 *   is what the native shells will set.
 */
export function openTestDb(file = ':memory:', journal: 'wal' | 'delete' = 'delete'): TestDb {
  const database = new DatabaseSync(file);
  if (file !== ':memory:') {
    database.exec(`PRAGMA journal_mode = ${journal}`);
    database.exec('PRAGMA synchronous = FULL');
  }
  const statements = { reads: 0, writes: 0 };
  return {
    engine: 'SQLite (node:sqlite, pruebas)',
    persistent: file !== ':memory:',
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
