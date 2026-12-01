import { invoke } from '@tauri-apps/api/core';
import type { LocalDb, Row, SqlStatement, SqlValue } from '../types';

/**
 * macOS and Windows: SQLite inside the Rust side of the Tauri shell (`src-tauri/src/db.rs`),
 * in the app's data folder. Our own two commands instead of the official SQL plugin, because
 * that plugin cannot run several statements in one transaction.
 */
export async function openTauriDb(): Promise<LocalDb> {
  const version = await invoke<string>('db_version');
  return {
    engine: `SQLite ${version} (nativo, escritorio)`,
    persistent: true,
    query(sql: string, params: readonly SqlValue[] = []): Promise<Row[]> {
      return invoke<Row[]>('db_query', { sql, params });
    },
    async batch(statements: readonly SqlStatement[]): Promise<void> {
      await invoke('db_batch', {
        statements: statements.map((s) => ({ sql: s.sql, params: s.params ?? [] })),
      });
    },
  };
}
