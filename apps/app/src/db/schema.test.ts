import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openTestDb } from './drivers/node.testing';
import { migrate, prepare, SCHEMA_VERSION } from './schema';

describe('the local schema', () => {
  it('creates every table on a new device, and a second start changes nothing', async () => {
    const db = openTestDb();
    await migrate(db);
    const tables = (await db.query(`SELECT name FROM sqlite_master WHERE type = 'table'`)).map(
      (row) => row.name,
    );
    expect(tables).toEqual(
      expect.arrayContaining([
        'local_state',
        'menu_category',
        'menu_item',
        'pos_order',
        'staff',
        'order_pending',
        'folio_counter',
      ]),
    );
    const writes = db.statements.writes;
    await migrate(db);
    expect(db.statements.writes).toBe(writes);
    const [row] = await db.query(`SELECT MAX(version) AS version FROM schema_migration`);
    expect(row?.version).toBe(SCHEMA_VERSION);
    db.close();
  });

  it('refuses a database written by a newer app, instead of guessing', async () => {
    const db = openTestDb();
    await migrate(db);
    await db.batch([
      { sql: `INSERT INTO schema_migration (version) VALUES (?)`, params: [SCHEMA_VERSION + 1] },
    ]);
    await expect(migrate(db)).rejects.toThrow(/update the app/);
    db.close();
  });

  it('keeps money as whole centavos: a text price is refused', async () => {
    const db = openTestDb();
    await migrate(db);
    await expect(
      db.batch([
        {
          sql: `INSERT INTO menu_item (id, sort_order, name, category_id, price, doc)
                VALUES ('x', 0, 'x', 'c', '25.50', '{}')`,
        },
      ]),
    ).rejects.toThrow();
    db.close();
  });

  it('what is deleted is overwritten on the disk, not only unlinked (un-pairing)', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'tamal-erase-'));
    try {
      const file = path.join(dir, 'tamal.db');
      const db = openTestDb(file);
      await prepare(db);
      const secret = 'Nombre-que-no-debe-quedar';
      await db.batch([
        {
          sql: `INSERT INTO staff (id, sort_order, name, doc) VALUES ('s', 0, ?, '{}')`,
          params: [secret],
        },
      ]);
      await db.batch([{ sql: `DELETE FROM staff` }]);
      db.close();
      expect(readFileSync(file).includes(Buffer.from(secret))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a batch is one transaction: a failing statement undoes the ones before it', async () => {
    const db = openTestDb();
    await migrate(db);
    await expect(
      db.batch([
        { sql: `INSERT INTO local_state (key, value) VALUES ('cursor', '1')` },
        { sql: `INSERT INTO local_state (key, value) VALUES ('cursor', '2')` },
      ]),
    ).rejects.toThrow();
    expect(await db.query(`SELECT * FROM local_state`)).toEqual([]);
    db.close();
  });

  it('5 (#720): what waited before it counts as passed over by a snapshot, in flight if pushed', async () => {
    const db = openTestDb();
    await migrate(db, 4);
    await db.batch([
      {
        sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES ('a', 1, 0), ('b', 1, 0)`,
      },
      {
        sql: `INSERT INTO push_batch (slot, key, digest, sent, created_ms)
              VALUES (1, 'k', 'd', '[{"id":"a","rev":1}]', 0)`,
      },
    ]);
    await migrate(db);
    expect(
      await db.query(
        `SELECT order_id, skipped, skipped_in_flight FROM order_pending ORDER BY order_id`,
      ),
    ).toEqual([
      { order_id: 'a', skipped: 'snapshot', skipped_in_flight: 1 },
      { order_id: 'b', skipped: 'snapshot', skipped_in_flight: 0 },
    ]);
    db.close();
  });

  it('6 (#734): a shift that waited before it counts as passed over by a snapshot, in flight if pushed', async () => {
    const db = openTestDb();
    await migrate(db, 5);
    await db.batch([
      {
        sql: `INSERT INTO shift_pending (shift_id, rev, queued_at) VALUES ('a', 1, 0), ('b', 1, 0)`,
      },
      {
        sql: `INSERT INTO cash_batch (slot, key, digest, sent, created_ms)
              VALUES (1, 'k', 'd', '{"shifts":[{"id":"a","rev":1}],"movements":["b"]}', 0)`,
      },
    ]);
    await migrate(db);
    expect(
      await db.query(
        `SELECT shift_id, skipped, skipped_in_flight FROM shift_pending ORDER BY shift_id`,
      ),
    ).toEqual([
      { shift_id: 'a', skipped: 'snapshot', skipped_in_flight: 1 },
      { shift_id: 'b', skipped: 'snapshot', skipped_in_flight: 0 },
    ]);
    db.close();
  });
});
