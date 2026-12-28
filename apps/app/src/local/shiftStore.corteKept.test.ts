import { centavos, type PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot } from './apply';
import { ANA, id, PASTOR, pullOf, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readShiftReport } from './shiftReport';
import { createShiftCommands } from './shiftStore';

/**
 * #1427: a cashier sells and charges in the open shift, closes it, and the tablet's next pull
 * drops the closed order (`apply.ts` `pruneOrders`). The corte read after that must still list
 * the shift's sale and its payment methods: it is what the cashier counted. The clock is pinned
 * both before and after the 05:00 business-day cut-off: the sale is in the shift's corte either way.
 */

const BETO: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};
const DEVICE = id(900);
const TABLE_ID = id(401);

async function soldAndClosed(startIso: string) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, BETO], open_orders: [] }));
  let clock = Date.parse(startIso);
  const tick = () => (clock += 1000);
  const who = {
    staffId: BETO.id,
    deviceId: DEVICE,
    folioPrefix: 'A',
    permissions: BETO.permissions,
  };
  const shifts = createShiftCommands(() => Promise.resolve(db), who, tick);
  const orders = createOrderCommands(() => Promise.resolve(db), who, tick);
  const opened = await shifts.open(10000);
  const order = await orders.addDish(
    { orderId: null, tableId: TABLE_ID },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  const paid = await orders.pay(order.id, {
    checkId: order.checks[0]?.id ?? '',
    method: 'cash',
    amount: order.totals.total,
    tip: 0,
    tendered: order.totals.total,
  });
  const closed = await shifts.close({
    counted: [{ denomination: centavos(100), count: 100 + Math.round(order.totals.total / 100) }],
    note: null,
  });
  // The server confirmed the push: nothing of this order waits any more.
  await db.batch([{ sql: `DELETE FROM order_pending` }]);
  // #1507, TM-1844: a pull of a business day more than 6 days later (closed orders stay a week)
  await applyPull(db, {
    ...pullOf('11', { shifts: [closed] }),
    server_time: '2026-12-31T12:00:00Z',
  });
  return { db, opened, order: paid, closed };
}

describe.each([
  ['02:35 local, before the 05:00 cut-off', '2026-12-23T08:35:00Z'],
  ['08:00 local, after the 05:00 cut-off', '2026-12-23T14:00:00Z'],
])('the corte of a closed shift (%s)', (_name, startIso) => {
  it('still lists the sale and its payment method once a pull dropped the closed order', async () => {
    const { db, closed } = await soldAndClosed(startIso);
    const left = await db.query(`SELECT id FROM pos_order`);
    expect(left).toEqual([]); // the pull dropped it, as in a shop
    const found = await readShiftReport(db, closed.id);
    expect(found).not.toBeNull();
    const report = found?.report;
    expect(report?.orders_closed).toBe(1);
    expect(report?.net_sales).toBeGreaterThan(0);
    expect(report?.by_method.map((m) => m.method)).toEqual(['cash']);
    expect(report?.by_method[0]?.amount).toBe(report?.net_sales);
  });
});

describe('the orders kept for a closed shift (#1427)', () => {
  const AT = '2026-12-23T14:00:00Z';

  it('a copy the tablet still holds wins: a reopened order counts as the server counts it', async () => {
    const { db, closed, order } = await soldAndClosed(AT);
    const reopened = { ...order, status: 'open' as const, reopen_count: 1 };
    await db.batch([
      {
        sql: `INSERT INTO pos_order (id, status, table_id, doc) VALUES (?, 'open', ?, ?)`,
        params: [order.id, order.table_id ?? null, JSON.stringify(reopened)],
      },
    ]);
    const report = (await readShiftReport(db, closed.id))?.report;
    // Open again: no longer a closed sale of the shift, whatever the kept copy said.
    expect(report?.orders_closed).toBe(0);
    expect(report?.orders_reopened).toBe(1);
  });

  it('survives a snapshot that still lists its shift, and goes when the snapshot drops the shift', async () => {
    const { db, closed } = await soldAndClosed(AT);
    const rows = () => db.query(`SELECT key FROM local_state WHERE key LIKE 'corte_orders:%'`);
    // #1822: no open bill (the fixture's bare one has no totals, and the corte now lists open bills)
    await applySnapshot(
      db,
      snapshotOf({ staff: [ANA, BETO], payment_shifts: [closed], open_orders: [] }),
    );
    expect(await rows()).toHaveLength(1);
    const found = await readShiftReport(db, closed.id);
    expect(found?.report.orders_closed).toBe(1);
    await db.batch([{ sql: `DELETE FROM shift_pending` }]); // the server confirmed the close
    await applySnapshot(db, snapshotOf({ staff: [ANA, BETO] }));
    expect(await rows()).toEqual([]);
  });

  it('goes with its shift when a pull drops the shift', async () => {
    const { db, closed } = await soldAndClosed(AT);
    const rows = () => db.query(`SELECT key FROM local_state WHERE key LIKE 'corte_orders:%'`);
    expect(await rows()).toHaveLength(1);
    await db.batch([{ sql: `DELETE FROM shift_pending` }]); // the server confirmed the close
    await applyPull(db, { ...pullOf('12'), server_time: '2027-02-01T00:00:00Z' });
    expect(await db.query(`SELECT id FROM pos_shift WHERE id = ?`, [closed.id])).toEqual([]);
    expect(await rows()).toEqual([]);
  });
});
