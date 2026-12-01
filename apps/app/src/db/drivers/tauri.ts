import { invoke } from '@tauri-apps/api/core';
import {
  describeDurability,
  type LocalDb,
  type Row,
  type SqlStatement,
  type SqlValue,
} from '../types';

/**
 * macOS and Windows: SQLite inside the Rust side of the Tauri shell (`src-tauri/src/db.rs`),
 * in the app's data folder. Our own two commands instead of the official SQL plugin, because
 * that plugin cannot run several statements in one transaction.
 */
export async function openTauriDb(): Promise<LocalDb> {
  const version = await invoke<string>('db_version');
  // Set when the file is opened, on the Rust side (`db::open`): write-ahead log, FULL.
  const pragma = async (name: string): Promise<SqlValue | undefined> =>
    (await invoke<Row[]>('db_query', { sql: `PRAGMA ${name}`, params: [] }))[0]?.[name];
  const durability = describeDurability(await pragma('journal_mode'), await pragma('synchronous'));
  return {
    engine: `SQLite ${version} (nativo, escritorio)`,
    persistent: true,
    durability,
    query(sql: string, params: readonly SqlValue[] = []): Promise<Row[]> {
      return invoke<Row[]>('db_query', { sql, params });
    },
    async batch(statements: readonly SqlStatement[]): Promise<void> {
      if (statements.length === 0) return;
      await invoke('db_batch', {
        statements: statements.map((s) => ({ sql: s.sql, params: s.params ?? [] })),
      });
    },
  };
}
