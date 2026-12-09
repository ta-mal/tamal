import type { LocalDb, SqlStatement } from './types';

/**
 * The device's schema, as changes in order. Never edit one that has shipped: add the next one.
 * Each is applied whole, with its number, in one transaction, or not at all; a device goes
 * forward only (docs/tamal/04-client-stack.md, section 6.4).
 *
 * What is in a column and what is in `doc`, and why: docs/tamal/06-local-data.md, section 2.
 * In short: a row is one document of the contract, kept whole as JSON in `doc`, because that
 * is the unit the server sends, merges and takes back. The columns beside it are copies of the
 * few facts the device looks rows up by; `local/rows.ts` is the one place that writes both.
 *
 * STRICT makes SQLite refuse a text where an integer belongs, which is what money needs.
 */
const MIGRATIONS: readonly (readonly string[])[] = [
  // 1. The stack proof of #138: a menu and a test order. Replaced whole by the next one.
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

  // 2. The local database of #142. The proof's tables held nothing that was not a copy of the
  //    server's menu or a test order, so they are dropped, not converted.
  [
    `DROP TABLE meta`,
    `DROP TABLE menu_category`,
    `DROP TABLE menu_item`,
    `DROP TABLE station`,
    `DROP TABLE draft_line`,

    // What exists once: the location, its settings, the sync cursor, this device's identity.
    `CREATE TABLE local_state (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID`,

    // The catalog of the snapshot. The server owns every row: the device only replaces them.
    `CREATE TABLE menu_category (
       id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, name TEXT NOT NULL,
       doc TEXT NOT NULL) STRICT`,
    `CREATE TABLE menu_item (
       id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, name TEXT NOT NULL,
       category_id TEXT NOT NULL, price INTEGER NOT NULL, doc TEXT NOT NULL) STRICT`,
    `CREATE TABLE modifier_group (
       id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, name TEXT NOT NULL,
       doc TEXT NOT NULL) STRICT`,
    `CREATE TABLE area (
       id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, name TEXT NOT NULL,
       doc TEXT NOT NULL) STRICT`,
    `CREATE TABLE floor_table (
       id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, name TEXT NOT NULL,
       area_id TEXT NOT NULL, doc TEXT NOT NULL) STRICT`,
    `CREATE TABLE station (
       id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, name TEXT NOT NULL,
       doc TEXT NOT NULL) STRICT`,
    `CREATE TABLE staff (
       id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, name TEXT NOT NULL,
       doc TEXT NOT NULL) STRICT`,

    // The working documents. `local_rev` counts the changes made on this device: 0 is "as the
    // server sent it". A document with changes the server has not confirmed has a row in
    // `outbox`.
    `CREATE TABLE pos_order (
       id TEXT PRIMARY KEY,
       status TEXT NOT NULL,
       business_date TEXT NOT NULL,
       table_id TEXT,
       assigned_to TEXT NOT NULL,
       folio TEXT NOT NULL,
       opened_ms INTEGER NOT NULL,
       total INTEGER NOT NULL,
       due INTEGER NOT NULL,
       local_rev INTEGER NOT NULL,
       doc TEXT NOT NULL) STRICT`,
    `CREATE INDEX pos_order_by_status ON pos_order (status, opened_ms)`,
    `CREATE INDEX pos_order_by_date ON pos_order (business_date, opened_ms)`,

    // The payments inside the orders, copied out: a shift's cash is the one sum the POS needs
    // across orders with no network (money rule 14). Rewritten with its order, every time.
    `CREATE TABLE pos_payment (
       id TEXT PRIMARY KEY,
       order_id TEXT NOT NULL,
       shift_id TEXT NOT NULL,
       method TEXT NOT NULL,
       amount INTEGER NOT NULL,
       tip INTEGER NOT NULL,
       reversed INTEGER NOT NULL) STRICT`,
    `CREATE INDEX pos_payment_by_order ON pos_payment (order_id)`,
    `CREATE INDEX pos_payment_by_shift ON pos_payment (shift_id)`,

    // `seen_whole` is 0 when the device may have missed part of the shift's cash: a snapshot
    // replaced what it had, and the shift was not one of the open shifts that snapshot
    // carries whole (with their cash movements and the orders already paid in them).
    `CREATE TABLE pos_shift (
       id TEXT PRIMARY KEY,
       status TEXT NOT NULL,
       device_id TEXT NOT NULL,
       business_date TEXT NOT NULL,
       opened_ms INTEGER NOT NULL,
       opening_float INTEGER NOT NULL,
       seen_whole INTEGER NOT NULL,
       local_rev INTEGER NOT NULL,
       doc TEXT NOT NULL) STRICT`,
    `CREATE INDEX pos_shift_by_status ON pos_shift (status, opened_ms)`,

    `CREATE TABLE pos_cash_movement (
       id TEXT PRIMARY KEY,
       shift_id TEXT NOT NULL,
       kind TEXT NOT NULL,
       amount INTEGER NOT NULL,
       created_ms INTEGER NOT NULL,
       local_rev INTEGER NOT NULL,
       doc TEXT NOT NULL) STRICT`,
    `CREATE INDEX pos_cash_movement_by_shift ON pos_cash_movement (shift_id, created_ms)`,

    // What waits to be pushed (#143): one row per document, however many times it changed,
    // because a push sends the whole document. `rev` is the document's `local_rev` when it
    // last changed; the row goes away when the server confirms that very `rev`.
    `CREATE TABLE outbox (
       entity TEXT NOT NULL,
       id TEXT NOT NULL,
       rev INTEGER NOT NULL,
       since_ms INTEGER NOT NULL,
       changed_ms INTEGER NOT NULL,
       attempts INTEGER NOT NULL,
       error TEXT,
       PRIMARY KEY (entity, id)) STRICT, WITHOUT ROWID`,
    `CREATE INDEX outbox_by_age ON outbox (since_ms)`,

    // Not data: one row that a transaction sets to "is what I read still true?" (1 or 0). The
    // CHECK refuses 0 and with it the whole transaction (see `expectRev` in local/rows.ts).
    `CREATE TABLE write_guard (holds INTEGER NOT NULL CHECK (holds = 1)) STRICT`,
    `INSERT INTO write_guard (holds) VALUES (1)`,
  ],

  // 3: the push loop (#143).
  [
    // The push that is on its way, written before its first byte leaves: at most one row.
    // `key` is its `Idempotency-Key`, `docs` which documents at which revision (JSON), and
    // `digest` a fingerprint of their content. An app that dies between sending and hearing
    // the answer finds the row and sends that very push again, with that very key.
    `CREATE TABLE outbox_batch (
       slot INTEGER PRIMARY KEY CHECK (slot = 1),
       key TEXT NOT NULL,
       digest TEXT NOT NULL,
       docs TEXT NOT NULL,
       created_ms INTEGER NOT NULL,
       attempts INTEGER NOT NULL) STRICT`,

    // What the server said about a document this device sent: the flags of the stored
    // document after the merge (contract section 5.2). For a manager, never for the waiter.
    `CREATE TABLE outbox_flag (
       entity TEXT NOT NULL,
       id TEXT NOT NULL,
       flags TEXT NOT NULL,
       at_ms INTEGER NOT NULL,
       PRIMARY KEY (entity, id)) STRICT, WITHOUT ROWID`,
  ],
];

/** The newest schema: what a device has after `migrate`. */
export const SCHEMA_VERSION = MIGRATIONS.length;

/**
 * Brings the database to the current schema. Safe to call on every start, and safe to be
 * killed in: a migration that did not finish left nothing behind.
 *
 * A database from a newer version of the app (someone installed an older build over it) is
 * refused, not guessed at.
 */
export async function migrate(db: LocalDb, upTo: number = SCHEMA_VERSION): Promise<void> {
  // Looked at before it is written: a device that is up to date starts without a write.
  const known = await db.query(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migration'`,
  );
  if (known.length === 0) {
    await db.batch([
      { sql: `CREATE TABLE IF NOT EXISTS schema_migration (version INTEGER PRIMARY KEY)` },
    ]);
  }
  const rows = await db.query(`SELECT COALESCE(MAX(version), 0) AS version FROM schema_migration`);
  const current = Number(rows[0]?.version ?? 0);
  if (current > SCHEMA_VERSION) {
    throw new Error(
      `The local database is at schema ${current} and this app knows up to ${SCHEMA_VERSION}: update the app.`,
    );
  }

  for (const [index, statements] of MIGRATIONS.entries()) {
    const version = index + 1;
    if (version <= current || version > upTo) continue;
    const batch: SqlStatement[] = statements.map((sql) => ({ sql }));
    // The version is inserted, not upserted: a second copy of the app migrating at the same
    // moment fails here, and its whole migration is undone.
    batch.push({ sql: `INSERT INTO schema_migration (version) VALUES (?)`, params: [version] });
    await db.batch(batch);
  }
}
