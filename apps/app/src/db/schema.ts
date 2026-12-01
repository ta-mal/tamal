import type { LocalDb, SqlStatement } from './types';

/**
 * Schema changes, in order. Never edit one that has shipped: add the next one.
 * STRICT makes SQLite refuse a text where an integer belongs, which is what money needs.
 */
const MIGRATIONS: readonly (readonly string[])[] = [
  [
    `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT`,
    `CREATE TABLE menu_category (
       id TEXT PRIMARY KEY, name TEXT NOT NULL, sort_order INTEGER NOT NULL) STRICT`,
    `CREATE TABLE menu_item (
       id TEXT PRIMARY KEY, category_id TEXT, name TEXT NOT NULL, short_name TEXT,
       price INTEGER NOT NULL, station_id TEXT, sort_order INTEGER NOT NULL,
       is_available INTEGER NOT NULL) STRICT`,
    `CREATE TABLE station (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL) STRICT`,
    `CREATE TABLE draft_line (
       id TEXT PRIMARY KEY, menu_item_id TEXT NOT NULL, name TEXT NOT NULL,
       unit_price INTEGER NOT NULL, station_id TEXT, created_at TEXT NOT NULL) STRICT`,
  ],
];

/** Brings the database to the current schema. Safe to call on every start. */
export async function migrate(db: LocalDb): Promise<void> {
  await db.batch([
    { sql: `CREATE TABLE IF NOT EXISTS schema_migration (version INTEGER PRIMARY KEY)` },
  ]);
  const rows = await db.query(`SELECT COALESCE(MAX(version), 0) AS version FROM schema_migration`);
  const current = Number(rows[0]?.version ?? 0);

  for (const [index, statements] of MIGRATIONS.entries()) {
    const version = index + 1;
    if (version <= current) continue;
    const batch: SqlStatement[] = statements.map((sql) => ({ sql }));
    batch.push({ sql: `INSERT INTO schema_migration (version) VALUES (?)`, params: [version] });
    // One transaction per migration: it is applied whole, with its version, or not at all.
    await db.batch(batch);
  }
}
