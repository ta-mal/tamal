import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite';
import {
  describeDurability,
  type LocalDb,
  type Row,
  type SqlStatement,
  type SqlValue,
} from '../types';

const DATABASE = 'tamal';

/**
 * Where write-ahead logging is switched on. It makes a save one flush to disk instead of two
 * or three, and it is only switched on where the app was run and checked with it: the iOS
 * simulator so far. Android keeps the journal its SQLite opens with, which is as safe and
 * slower, until the tablet check (docs/tamal/04-client-stack.md, H2) is done with `true` here.
 */
const WRITE_AHEAD_LOG: Readonly<Record<'ios' | 'android', boolean>> = {
  ios: true,
  android: false,
};

/** `PRAGMA synchronous`: 2 is FULL, the least this app accepts. */
const FULL = 2;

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

  const first = async (sql: string): Promise<Row | undefined> =>
    ((await connection.query(sql)).values as Row[] | undefined)?.[0];
  const pragma = async (name: string): Promise<SqlValue | undefined> =>
    (await first(`PRAGMA ${name}`))?.[name];

  if (WRITE_AHEAD_LOG[platform]) {
    // Answers the mode it ended in. If the file cannot change mode, the old one stays: fine.
    await first(`PRAGMA journal_mode = WAL`).catch(() => undefined);
  }
  if (Number(await pragma('synchronous')) < FULL) {
    await connection.query(`PRAGMA synchronous = FULL`);
  }
  const synchronous = await pragma('synchronous');
  if (Number(synchronous) < FULL) {
    throw new Error(`SQLite does not confirm writes to disk (synchronous=${String(synchronous)}).`);
  }
  const durability = describeDurability(await pragma('journal_mode'), synchronous);
  const versionRow = await first(`SELECT sqlite_version() AS version`);

  return {
    engine: `SQLite ${String(versionRow?.version ?? '')} (nativo, ${platform === 'ios' ? 'iOS' : 'Android'})`,
    persistent: true,
    durability,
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
