import { describe, expect, it } from 'vitest';
import { openTestDb } from './drivers/node.testing';
import { migrate, SCHEMA_VERSION } from './schema';
import type { LocalDb } from './types';

async function tables(db: LocalDb): Promise<string[]> {
  const rows = await db.query(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
  );
  return rows.map((row) => String(row.name));
}

async function version(db: LocalDb): Promise<number> {
  const rows = await db.query(`SELECT MAX(version) AS version FROM schema_migration`);
  return Number(rows[0]?.version);
}

const CURRENT_TABLES = [
  'area',
  'floor_table',
  'local_state',
  'menu_category',
  'menu_item',
  'modifier_group',
  'outbox',
  'outbox_batch',
  'outbox_flag',
  'pos_cash_movement',
  'pos_order',
  'pos_payment',
  'pos_shift',
  'schema_migration',
  'staff',
  'station',
  'write_guard',
];

describe('the schema of the local database', () => {
  it('brings a new database to the current schema', async () => {
    const db = openTestDb();
    await migrate(db);
    expect(await version(db)).toBe(SCHEMA_VERSION);
    expect(await tables(db)).toEqual(CURRENT_TABLES);
  });

  it('is safe to run on every start', async () => {
    const db = openTestDb();
    await migrate(db);
    await db.batch([{ sql: `INSERT INTO local_state (key, value) VALUES ('cursor', '7')` }]);
    await migrate(db);
    await migrate(db);
    expect(await version(db)).toBe(SCHEMA_VERSION);
    expect(await db.query(`SELECT value FROM local_state`)).toEqual([{ value: '7' }]);
    expect(await db.query(`SELECT version FROM schema_migration ORDER BY version`)).toHaveLength(
      SCHEMA_VERSION,
    );
  });

  it('moves a device that ran the stack proof forward, leaving none of its tables', async () => {
    const db = openTestDb();
    await migrate(db, 1);
    // What a device used in the hardware checks holds: a menu and a test order.
    await db.batch([
      { sql: `INSERT INTO meta (key, value) VALUES ('cursor', '3')` },
      {
        sql: `INSERT INTO menu_item (id, category_id, name, price, sort_order, is_available)
              VALUES ('i1', 'c1', 'Taco', 2800, 1, 1)`,
      },
      {
        sql: `INSERT INTO draft_line (id, menu_item_id, name, unit_price, created_at)
              VALUES ('l1', 'i1', 'Taco', 2800, '2026-12-01T20:00:00Z')`,
      },
    ]);
    expect(await version(db)).toBe(1);

    await migrate(db);
    expect(await version(db)).toBe(SCHEMA_VERSION);
    expect(await tables(db)).toEqual(CURRENT_TABLES);
    // The proof's menu is gone with its table: the next snapshot brings the real one.
    expect(await db.query(`SELECT * FROM menu_item`)).toEqual([]);
  });

  it('applies a migration whole or not at all', async () => {
    const db = openTestDb();
    await migrate(db, 1);
    // Something migration 2 does not expect: one of the tables it drops is already gone.
    await db.batch([{ sql: `DROP TABLE draft_line` }]);
    await expect(migrate(db)).rejects.toThrow(/draft_line/);
    // Nothing of migration 2 stayed: not its tables, not its number.
    expect(await version(db)).toBe(1);
    expect(await tables(db)).toEqual([
      'menu_category',
      'menu_item',
      'meta',
      'schema_migration',
      'station',
    ]);
  });

  it('gives a device that already sells the tables of the push loop, and keeps what it had waiting', async () => {
    const db = openTestDb();
    await migrate(db, 2);
    await db.batch([
      {
        sql: `INSERT INTO outbox (entity, id, rev, since_ms, changed_ms, attempts) VALUES (?, ?, ?, ?, ?, 0)`,
        params: ['order', 'o-1', 3, 1000, 2000],
      },
    ]);
    await migrate(db);
    expect(await version(db)).toBe(SCHEMA_VERSION);
    expect(await tables(db)).toEqual(CURRENT_TABLES);
    expect(await db.query(`SELECT entity, id, rev, since_ms FROM outbox`)).toEqual([
      { entity: 'order', id: 'o-1', rev: 3, since_ms: 1000 },
    ]);
    // At most one push is on its way.
    const batch = (key: string) => ({
      sql: `INSERT INTO outbox_batch (slot, key, digest, docs, created_ms, attempts) VALUES (?, ?, 'd', '[]', 1, 0)`,
      params: [key === 'first' ? 1 : 2, key],
    });
    await db.batch([batch('first')]);
    await expect(db.batch([batch('second')])).rejects.toThrow(/CHECK/i);
  });

  it('refuses a database written by a newer version of the app', async () => {
    const db = openTestDb();
    await migrate(db);
    await db.batch([
      { sql: `INSERT INTO schema_migration (version) VALUES (?)`, params: [SCHEMA_VERSION + 1] },
    ]);
    await expect(migrate(db)).rejects.toThrow(/update the app/);
  });

  it('refuses money that is not a whole number of centavos', async () => {
    const db = openTestDb();
    await migrate(db);
    const insert = (price: number | string) =>
      db.batch([
        {
          sql: `INSERT INTO menu_item (id, sort_order, name, category_id, price, doc)
                VALUES ('i1', 1, 'Taco', 'c1', ?, '{}')`,
          params: [price],
        },
      ]);
    await expect(insert(28.5)).rejects.toThrow();
    await expect(insert('veintiocho')).rejects.toThrow();
    await insert(2800);
  });

  it('has a write guard that undoes a transaction whose expectation does not hold', async () => {
    const db = openTestDb();
    await migrate(db);
    const guarded = (holds: number) =>
      db.batch([
        { sql: `INSERT INTO local_state (key, value) VALUES ('cursor', 'new')` },
        { sql: `UPDATE write_guard SET holds = ?`, params: [holds] },
      ]);
    await expect(guarded(0)).rejects.toThrow(/CHECK/i);
    expect(await db.query(`SELECT * FROM local_state`)).toEqual([]);
    await guarded(1);
    expect(await db.query(`SELECT value FROM local_state`)).toEqual([{ value: 'new' }]);
  });
});
