import { DatabaseSync } from 'node:sqlite';
import type { LocalDb, Row, SqlStatement, SqlValue } from '../types';

/**
 * For unit tests only: real SQLite through Node's built-in module, in memory.
 * The store's SQL is tested against a real engine, not against a mock of one.
 */
export function openTestDb(): LocalDb {
  const database = new DatabaseSync(':memory:');
  return {
    engine: 'SQLite (node:sqlite, pruebas)',
    persistent: false,
    query(sql: string, params: readonly SqlValue[] = []): Promise<Row[]> {
      return Promise.resolve(database.prepare(sql).all(...params) as Row[]);
    },
    batch(statements: readonly SqlStatement[]): Promise<void> {
      database.exec('BEGIN');
      try {
        for (const statement of statements) {
          database.prepare(statement.sql).run(...(statement.params ?? []));
        }
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
      return Promise.resolve();
    },
  };
}
