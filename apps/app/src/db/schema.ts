import type { LocalDb, SqlStatement } from './types';

/**
 * The device's schema, as changes in order. Never edit one that has shipped: add the next one.
 * Each is applied whole, with its number, in one transaction, or not at all; a device only goes
 * forward (docs/tamal/04-client-stack.md section 4.5), and a fresh snapshot is always a way out
 * because the server holds the truth for everything that has synced.
 *
 * A row is one document of the contract, kept whole as JSON in `doc`: that is the unit the
 * server sends and takes back. The columns beside it are copies of the few facts the device
 * looks rows up or sorts by; `local/apply.ts` is the one place that writes both.
 *
 * STRICT makes SQLite refuse a text where an integer belongs, which is what money needs.
 */
const MIGRATIONS: readonly (readonly string[])[] = [
  // 1. #142: the snapshot and the pull.
  [
    // What exists once: the location, its settings, the tenant, the cursor of the pull.
    `CREATE TABLE local_state (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID`,

    // The catalog. The server owns every row: the device only replaces or deletes them.
    `CREATE TABLE menu_category (
       id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, name TEXT NOT NULL,
       doc TEXT NOT NULL) STRICT`,
    `CREATE TABLE menu_item (
       id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, name TEXT NOT NULL,
       category_id TEXT NOT NULL, price INTEGER NOT NULL, doc TEXT NOT NULL) STRICT`,
    `CREATE INDEX menu_item_by_category ON menu_item (category_id, sort_order)`,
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
    // Without their PIN verifiers: those stay sealed in the tablet's vault (device/tablet.ts).
    `CREATE TABLE staff (
       id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, name TEXT NOT NULL,
       doc TEXT NOT NULL) STRICT`,

    // The working documents, as the server last sent them. #143 adds what the device changed.
    `CREATE TABLE pos_order (
       id TEXT PRIMARY KEY, status TEXT NOT NULL, table_id TEXT, doc TEXT NOT NULL) STRICT`,
    `CREATE INDEX pos_order_by_status ON pos_order (status)`,
    `CREATE TABLE pos_shift (id TEXT PRIMARY KEY, status TEXT NOT NULL, doc TEXT NOT NULL) STRICT`,
    `CREATE TABLE pos_cash_movement (
       id TEXT PRIMARY KEY, shift_id TEXT NOT NULL, doc TEXT NOT NULL) STRICT`,
    `CREATE INDEX pos_cash_movement_by_shift ON pos_cash_movement (shift_id)`,
  ],
  // 2. #165: orders written on this device.
  [
    // An order this device changed and the server has not confirmed. The row of `pos_order`
    // holds the document; this says it is not the server's copy yet, so no snapshot and no
    // pull may replace or empty it. `rev` counts the device's changes; #143 pushes, and
    // removes the row only when the server confirmed the revision it sent.
    `CREATE TABLE order_pending (
       order_id TEXT PRIMARY KEY, rev INTEGER NOT NULL, queued_at INTEGER NOT NULL
     ) STRICT, WITHOUT ROWID`,
    // The device's human number counter. It is not in DATA_TABLES: a new snapshot must not
    // send it back to 0, or the device would repeat a folio.
    `CREATE TABLE folio_counter (id INTEGER PRIMARY KEY CHECK (id = 1), value INTEGER NOT NULL) STRICT`,
  ],
  // 3. #143: the push.
  [
    // The server refused this revision (`rejected`, or a `422` for it alone): a bug to report,
    // never a sale to drop. It stays on the device and is not sent again until it changes.
    `ALTER TABLE order_pending ADD COLUMN refused TEXT`,
    // The one push on its way: which revisions it carries, a fingerprint of their documents and
    // the `Idempotency-Key`. Written before the push leaves, so every try at the same documents,
    // after a lost answer or a killed app, goes under the same key (contract 5.3, rule 9).
    `CREATE TABLE push_batch (
       slot INTEGER PRIMARY KEY CHECK (slot = 1), key TEXT NOT NULL, digest TEXT NOT NULL,
       sent TEXT NOT NULL, created_ms INTEGER NOT NULL) STRICT`,
  ],
  // 4. #175: cash shifts written on this device.
  [
    // A shift this device opened or closed and the server has not confirmed (same idea as
    // `order_pending`): `rev` counts the device's changes, the row goes only when the server
    // confirmed the revision that was sent.
    `CREATE TABLE shift_pending (
       shift_id TEXT PRIMARY KEY, rev INTEGER NOT NULL, queued_at INTEGER NOT NULL, refused TEXT
     ) STRICT, WITHOUT ROWID`,
    // A cash movement is append-only, so it only waits or is confirmed.
    `CREATE TABLE cash_pending (
       movement_id TEXT PRIMARY KEY, queued_at INTEGER NOT NULL, refused TEXT
     ) STRICT, WITHOUT ROWID`,
    // The one cash push on its way (`push_batch`'s twin): shifts and movements it carries, a
    // fingerprint of their documents and the `Idempotency-Key`.
    `CREATE TABLE cash_batch (
       slot INTEGER PRIMARY KEY CHECK (slot = 1), key TEXT NOT NULL, digest TEXT NOT NULL,
       sent TEXT NOT NULL, created_ms INTEGER NOT NULL) STRICT`,
  ],
  // 5. #720: a pull or a snapshot passed over the server's copy of this waiting order and its
  // cursor moved on, so no later pull brings that copy. When the push is confirmed with nothing
  // new to pull (`unchanged`, or an answer to a push that was out when the copy was skipped:
  // `skipped_in_flight`), the device asks again: a pull from before that page (`local_state`
  // `refetch_from`), or a new snapshot.
  [
    `ALTER TABLE order_pending ADD COLUMN skipped TEXT CHECK (skipped IN ('pull', 'snapshot'))`,
    `ALTER TABLE order_pending ADD COLUMN skipped_in_flight INTEGER NOT NULL DEFAULT 0`,
    // What waits from before this version may have been skipped already: no cursor before it
    // is known, so it counts as passed over by a snapshot, and by one taken while its push was
    // out when a push carries it.
    `UPDATE order_pending SET skipped = 'snapshot', skipped_in_flight = EXISTS (
       SELECT 1 FROM push_batch, json_each(push_batch.sent) AS sent
       WHERE json_extract(sent.value, '$.id') = order_pending.order_id)`,
  ],
  // 6. #734: the same marks for a cash shift this device opened or closed and has not pushed
  // (`shift_pending`), against the cash push on its way (`cash_batch`). Cash movements get no
  // mark (see `refetch.ts`).
  [
    `ALTER TABLE shift_pending ADD COLUMN skipped TEXT CHECK (skipped IN ('pull', 'snapshot'))`,
    `ALTER TABLE shift_pending ADD COLUMN skipped_in_flight INTEGER NOT NULL DEFAULT 0`,
    `UPDATE shift_pending SET skipped = 'snapshot', skipped_in_flight = EXISTS (
       SELECT 1 FROM cash_batch, json_each(cash_batch.sent, '$.shifts') AS sent
       WHERE json_extract(sent.value, '$.id') = shift_pending.shift_id)`,
  ],
  // 7. #168: the PIN sessions this device wrote and the server has not confirmed. A session never
  // changes, so it only waits, is confirmed (the row goes) or is refused (`refused` says why).
  [
    `CREATE TABLE pin_session_pending (
       id TEXT PRIMARY KEY, doc TEXT NOT NULL, queued_at INTEGER NOT NULL, refused TEXT
     ) STRICT, WITHOUT ROWID`,
  ],
  // 8. #1019: a shift the server answered `wrong_device` or `wrong_location` keeps waiting for a
  // pairing fix; `misplaced` holds that code so a recount can say so instead of "wait".
  [`ALTER TABLE shift_pending ADD COLUMN misplaced TEXT`],
  // 9. #1243: what this device sold, kept past the orders. The device drops closed orders once
  // their shift is gone, so "Lo más pedido" (the last 14 days) reads this table instead: one row
  // per sent line, written by a trigger each time an order document is stored (by the server's
  // copy or this device's own), so a line is counted once however often its order comes back.
  // `live` is 0 once the line is voided or replaced. A weight counts as one sale, not its kilos.
  // It is not in DATA_TABLES (a snapshot keeps it); `clearLocal` empties it.
  [
    `CREATE TABLE sold_line (
       line_id TEXT PRIMARY KEY, location_id TEXT NOT NULL, menu_item_id TEXT NOT NULL,
       qty REAL NOT NULL, sent_at TEXT NOT NULL, live INTEGER NOT NULL) STRICT`,
    `CREATE INDEX sold_line_by_location ON sold_line (location_id, sent_at)`,
    `INSERT OR REPLACE INTO sold_line (line_id, location_id, menu_item_id, qty, sent_at, live)
       SELECT json_extract(l.value, '$.id'), json_extract(o.doc, '$.location_id'),
              json_extract(l.value, '$.menu_item_id'),
              CASE WHEN json_extract(l.value, '$.sold_by_weight') = 1 THEN 1.0
                   ELSE CAST(json_extract(l.value, '$.qty') AS REAL) END,
              json_extract(l.value, '$.sent_at'),
              json_extract(l.value, '$.void') IS NULL
                AND json_extract(l.value, '$.superseded_by') IS NULL
         FROM (SELECT doc FROM pos_order
                WHERE json_valid(doc) AND json_type(doc, '$.lines') = 'array') o,
              json_each(o.doc, '$.lines') l
        WHERE json_type(l.value, '$.sent_at') = 'text'
          AND json_type(l.value, '$.id') = 'text'
          AND json_type(l.value, '$.menu_item_id') = 'text'
          AND json_type(l.value, '$.qty') IN ('text', 'integer', 'real')
          AND json_type(o.doc, '$.location_id') = 'text'`,
    // A document of an odd shape is left alone: it must never stop an order from being saved.
    `CREATE TRIGGER pos_order_sold AFTER INSERT ON pos_order
       WHEN json_valid(NEW.doc) AND json_type(NEW.doc, '$.lines') = 'array' BEGIN
       INSERT OR REPLACE INTO sold_line (line_id, location_id, menu_item_id, qty, sent_at, live)
       SELECT json_extract(l.value, '$.id'), json_extract(NEW.doc, '$.location_id'),
              json_extract(l.value, '$.menu_item_id'),
              CASE WHEN json_extract(l.value, '$.sold_by_weight') = 1 THEN 1.0
                   ELSE CAST(json_extract(l.value, '$.qty') AS REAL) END,
              json_extract(l.value, '$.sent_at'),
              json_extract(l.value, '$.void') IS NULL
                AND json_extract(l.value, '$.superseded_by') IS NULL
         FROM json_each(NEW.doc, '$.lines') l
        WHERE json_type(l.value, '$.sent_at') = 'text'
          AND json_type(l.value, '$.id') = 'text'
          AND json_type(l.value, '$.menu_item_id') = 'text'
          AND json_type(l.value, '$.qty') IN ('text', 'integer', 'real')
          AND json_type(NEW.doc, '$.location_id') = 'text';
     END`,
  ],
  // 10. #1244: a dish a manager marked agotado (or back) on this device and the server has not
  // answered. One row per dish: a newer mark replaces the older (the latest clock wins on the
  // server anyway). `was_available` is the dish as it stood before the first unanswered mark, to
  // put back if the server refuses it. The proof is for one mark and goes with it.
  [
    `CREATE TABLE availability_pending (
       item_id TEXT PRIMARY KEY, is_available INTEGER NOT NULL CHECK (is_available IN (0, 1)),
       changed_ms INTEGER NOT NULL, authorized_by TEXT NOT NULL, proof TEXT NOT NULL,
       was_available INTEGER NOT NULL CHECK (was_available IN (0, 1)), queued_at INTEGER NOT NULL
     ) STRICT, WITHOUT ROWID`,
  ],
  // 11. #1664: a mark the cook made from Cocina in her own PIN session, with no manager's PIN:
  // the session (its JSON) goes to the server in place of a manager's proof (`proof` is empty).
  // Null on a manager's mark, and on every mark written before this.
  [`ALTER TABLE availability_pending ADD COLUMN pin_session TEXT`],
  // 12. #1728: how long the mark lasts ('day_end' "Por hoy", the default, or 'removed' "Hasta que
  // lo quite"), and the `sold_out` this tablet shows for it until the server answers (its JSON:
  // who, since, and when "Por hoy" ends by the location's business day). Null on a back mark.
  [
    `ALTER TABLE availability_pending ADD COLUMN until TEXT NOT NULL DEFAULT 'day_end'
       CHECK (until IN ('day_end', 'removed'))`,
    `ALTER TABLE availability_pending ADD COLUMN sold_out TEXT`,
  ],
  // 13. #1762: a "Lista para servir" tap still in its 5 s "Deshacer", written down at the tap
  // (`heldServes.ts`, its JSON in `doc`) so a tablet that closes within it saves it at the next
  // start. It is not in DATA_TABLES (a snapshot keeps it); `clearLocal` empties it.
  [`CREATE TABLE serve_held (id TEXT PRIMARY KEY, doc TEXT NOT NULL) STRICT, WITHOUT ROWID`],
  // 14. #1904: a factura a guest asked for at a check. `doc` is the PUT body (JSON, with the
  // guest's personal data) until the server answers 200 or refuses it for good; then it is NULL,
  // so the tablet keeps only "a factura was asked for this check" (`factura.ts`). A snapshot
  // keeps the rows (a request the server has not taken yet); `clearLocal` empties the table.
  [
    `CREATE TABLE factura_request (
       id TEXT PRIMARY KEY, order_id TEXT NOT NULL, check_id TEXT, doc TEXT,
       queued_at INTEGER NOT NULL, sent_at INTEGER
     ) STRICT, WITHOUT ROWID`,
  ],
  // 15. #1923 (proposed, "apartar-mesa"): a hold or an out-of-service mark of a table made on this
  // device that the server has not answered. One row per table and fact (`kind`): a newer mark
  // replaces the older (the latest clock wins on the server anyway). `fact` (JSON) is what the
  // table shows for it; `was` (JSON, 'null' when none) is what it showed before the first
  // unanswered mark, to put back if the server refuses. The PIN session goes with it; `name` is
  // personal data of a guest and is never logged.
  [
    `CREATE TABLE table_mark_pending (
       table_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('hold', 'out_of_service')),
       on_ INTEGER NOT NULL CHECK (on_ IN (0, 1)), held_for TEXT, name TEXT,
       changed_ms INTEGER NOT NULL, authorized_by TEXT NOT NULL, pin_session TEXT NOT NULL,
       fact TEXT NOT NULL, was TEXT NOT NULL, queued_at INTEGER NOT NULL,
       PRIMARY KEY (table_id, kind)
     ) STRICT, WITHOUT ROWID`,
  ],
];

/** The newest schema: what a device has after `migrate`. */
export const SCHEMA_VERSION = MIGRATIONS.length;

/** Every table that holds the location's data, for a snapshot or a reset to empty. */
export const DATA_TABLES = [
  'local_state',
  'menu_category',
  'menu_item',
  'modifier_group',
  'area',
  'floor_table',
  'station',
  'staff',
  'pos_order',
  'pos_shift',
  'pos_cash_movement',
  'order_pending',
  'push_batch',
  'shift_pending',
  'cash_pending',
  'cash_batch',
  'pin_session_pending',
  'availability_pending',
  'factura_request',
  'table_mark_pending',
] as const;

/** Every driver's database before first use: settings of the connection, then the schema. */
export async function prepare(db: LocalDb): Promise<void> {
  // Deleted rows are overwritten with zeros, not only unlinked: what a tablet empties when it
  // leaves its location (staff names, orders) cannot be read back from the file.
  await db.query('PRAGMA secure_delete = ON');
  await migrate(db);
}

/**
 * Brings the database to the current schema. Safe to call on every start, and safe to be killed
 * in: a migration that did not finish left nothing behind. A database from a newer version of
 * the app (an older build installed over it) is refused, not guessed at.
 */
export async function migrate(db: LocalDb, upTo: number = SCHEMA_VERSION): Promise<void> {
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
      `The local database is at schema ${String(current)} and this app knows up to ${String(SCHEMA_VERSION)}: update the app.`,
    );
  }
  for (const [index, statements] of MIGRATIONS.entries()) {
    const version = index + 1;
    // `upTo` stops early only in tests of a migration over data written before it.
    if (version <= current || version > upTo) continue;
    const batch: SqlStatement[] = statements.map((sql) => ({ sql }));
    // Inserted, not upserted: a second copy of the app migrating at the same moment fails here,
    // and its whole migration is undone.
    batch.push({ sql: `INSERT INTO schema_migration (version) VALUES (?)`, params: [version] });
    await db.batch(batch);
  }
}
