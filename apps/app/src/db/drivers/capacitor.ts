import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite';
import type { LocalDb, Row, SqlStatement, SqlValue } from '../types';

const DATABASE = 'tamal';

/**
 * iOS and Android: a native SQLite file in the app's own data folder, which the system does
 * not evict the way it may evict a webview's storage. Reached through
 * `@capacitor-community/sqlite`.
 */
export async function openCapacitorDb(platform: 'ios' | 'android'): Promise<LocalDb> {
  const sqlite = new SQLiteConnection(CapacitorSQLite);

  // After a webview reload the native side may still hold the connection: reuse it.
  const consistent = (await sqlite.checkConnectionsConsistency()).result === true;
  const exists = (await sqlite.isConnection(DATABASE, false)).result === true;
  const connection =
    consistent && exists
      ? await sqlite.retrieveConnection(DATABASE, false)
      : await sqlite.createConnection(DATABASE, false, 'no-encryption', 1, false);
  await connection.open();

  const version = await connection.query(`SELECT sqlite_version() AS version`);
  const versionRow = (version.values as Row[] | undefined)?.[0];

  return {
    engine: `SQLite ${String(versionRow?.version ?? '')} (nativo, ${platform === 'ios' ? 'iOS' : 'Android'})`,
    persistent: true,
    async query(sql: string, params: readonly SqlValue[] = []): Promise<Row[]> {
      const result = await connection.query(sql, [...params]);
      return (result.values as Row[] | undefined) ?? [];
    },
    async batch(statements: readonly SqlStatement[]): Promise<void> {
      if (statements.length === 0) return;
      // `transaction: true` wraps the whole set in BEGIN ... COMMIT on the native side.
      await connection.executeSet(
        statements.map((s) => ({ statement: s.sql, values: [...(s.params ?? [])] })),
        true,
      );
    },
  };
}
