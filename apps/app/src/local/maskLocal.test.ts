import { centavos, type PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applyPull, applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, pullOf, snapshotOf, T0 } from './fixtures.testing';
import { maskStoredTexts } from './maskStored';
import { createOrderCommands } from './orderStore';
import { createShiftCommands } from './shiftStore';
import { openMasked } from './store';

/** #912 item 7: the tablet keeps no card number in its own copies, new or already stored. */
const SAID = 'tarjeta 4242 4242 4242 4242';
const HIDDEN = 'tarjeta **** **** **** 4242';
const BETO: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};
const WHO = {
  staffId: BETO.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: BETO.permissions,
};

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, BETO], open_orders: [] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const tick = () => (clock += 1000);
  return {
    db,
    orders: createOrderCommands(() => Promise.resolve(db), WHO, tick),
    shifts: createShiftCommands(() => Promise.resolve(db), WHO, tick),
  };
}

const docs = async (db: LocalDb, table: string) =>
  (await db.query(`SELECT doc FROM ${table}`)).map((r) => String(r.doc)).join('\n');

describe('a text typed on the tablet is stored masked', () => {
  it('a dish note', async () => {
    const { db, orders } = await tablet();
    await orders.addDish(
      { orderId: null, tableId: id(401) },
      { menuItemId: PASTOR.id, qty: 1, note: SAID },
    );
    expect(await docs(db, 'pos_order')).toContain(HIDDEN);
    expect(await docs(db, 'pos_order')).not.toContain('4242 4242 4242 4242');
  });

  it('a shift close note, kept queued to push', async () => {
    const { db, shifts } = await tablet();
    await shifts.open(150000);
    await shifts.close({ counted: [{ denomination: centavos(50000), count: 3 }], note: SAID });
    expect(await docs(db, 'pos_shift')).toContain(HIDDEN);
    expect(await docs(db, 'pos_shift')).not.toContain('4242 4242 4242 4242');
    expect(await db.query(`SELECT shift_id FROM shift_pending`)).toHaveLength(1);
  });
});

describe('a copy the server sends is stored masked', () => {
  it('a pulled order, shift and cash movement', async () => {
    const { db } = await tablet();
    const order = {
      id: id(800),
      location_id: LOCATION_ID,
      status: 'open',
      note: SAID,
      table_label: SAID,
      lines: [],
      payments: [],
      events: [],
      checks: [],
    };
    const shift = { id: id(801), status: 'closed', close: { note: SAID, at: T0 } };
    const movement = { id: id(802), shift_id: id(801), note: SAID };
    await applyPull(
      db,
      pullOf('c1', {
        orders: [order],
        shifts: [shift],
        cash_movements: [movement],
      } as never),
    );
    for (const table of ['pos_order', 'pos_shift', 'pos_cash_movement']) {
      expect(await docs(db, table)).toContain(HIDDEN);
      expect(await docs(db, table)).not.toContain('4242 4242 4242 4242');
    }
  });
});

describe('copies stored before this change are masked once, unsent work kept', () => {
  async function withRawCopies() {
    const { db } = await tablet();
    const order = { id: id(810), status: 'open', table_id: null, note: SAID, lines: [] };
    const shift = { id: id(811), status: 'closed', close: { note: SAID, at: T0 } };
    const movement = { id: id(812), shift_id: id(811), note: SAID };
    await db.batch([
      {
        sql: `INSERT INTO pos_order (id, status, table_id, doc) VALUES (?, 'open', NULL, ?)`,
        params: [order.id, JSON.stringify(order)],
      },
      {
        sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 3, 7)`,
        params: [order.id],
      },
      {
        sql: `INSERT INTO pos_shift (id, status, doc) VALUES (?, 'closed', ?)`,
        params: [shift.id, JSON.stringify(shift)],
      },
      {
        sql: `INSERT INTO shift_pending (shift_id, rev, queued_at) VALUES (?, 2, 8)`,
        params: [shift.id],
      },
      {
        sql: `INSERT INTO pos_cash_movement (id, shift_id, doc) VALUES (?, ?, ?)`,
        params: [movement.id, movement.shift_id, JSON.stringify(movement)],
      },
      {
        sql: `INSERT INTO cash_pending (movement_id, queued_at) VALUES (?, 9)`,
        params: [movement.id],
      },
    ]);
    return { db, order };
  }

  it('masks the documents and leaves what waits to be pushed exactly as it was', async () => {
    const { db, order } = await withRawCopies();
    await maskStoredTexts(db);
    for (const table of ['pos_order', 'pos_shift', 'pos_cash_movement']) {
      expect(await docs(db, table)).toContain(HIDDEN);
      expect(await docs(db, table)).not.toContain('4242 4242 4242 4242');
    }
    expect(await db.query(`SELECT order_id, rev, queued_at FROM order_pending`)).toEqual([
      { order_id: order.id, rev: 3, queued_at: 7 },
    ]);
    expect(await db.query(`SELECT rev FROM shift_pending`)).toEqual([{ rev: 2 }]);
    expect(await db.query(`SELECT movement_id FROM cash_pending`)).toHaveLength(1);
    const row = (await db.query(`SELECT status, table_id FROM pos_order`))[0];
    expect(row).toEqual({ status: 'open', table_id: null });
  });

  it('skips a document of an odd shape and masks the others', async () => {
    const { db } = await withRawCopies();
    await db.batch([
      {
        sql: `INSERT INTO pos_order (id, status, table_id, doc) VALUES (?, 'open', NULL, ?)`,
        params: [id(820), JSON.stringify({ id: id(820), note: 'x', events: [{ data: null }] })],
      },
      {
        sql: `INSERT INTO pos_order (id, status, table_id, doc) VALUES (?, 'open', NULL, 'no json')`,
        params: [id(821)],
      },
    ]);
    await maskStoredTexts(db);
    expect(await docs(db, 'pos_order')).toContain(HIDDEN);
  });

  it('is done by opening the database', async () => {
    const { db } = await withRawCopies();
    const opened = await openMasked(
      () => undefined,
      () => Promise.resolve(db),
    );
    expect(opened).toBe(db);
    expect(await docs(db, 'pos_order')).not.toContain('4242 4242 4242 4242');
  });

  it('runs once: a second call does not read the documents again', async () => {
    const { db } = await withRawCopies();
    await maskStoredTexts(db);
    const before = db as unknown as { statements: { reads: number } };
    const reads = before.statements.reads;
    await maskStoredTexts(db);
    expect(before.statements.reads).toBe(reads + 1); // only the question "done already?"
  });
});
