import { centavos, type Order, type PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot } from './apply';
import { ANA, id, PASTOR, pullOf, snapshotOf } from './fixtures.testing';
import { readMyShift } from './myShift';
import { createOrderCommands } from './orderStore';
import { noteServerTime, resetServerClock } from './serverClock';
import { createShiftCommands } from './shiftStore';

/**
 * #1507 (proposed, recommended default "dia-de-negocio-mi-turno"): a waiter's "Mi turno" counts
 * her business day, not the open cash shift. When the cashier closes the shift her sales and tips
 * were taken in, they stay on her screen (the tablet keeps the day's closed orders, and a
 * snapshot brings them since contract 0.97.0); the next business day they go.
 */
const BETO: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};
const DEVICE = id(900);
// The fixtures' location: America/Mexico_City, cutoff 04:00. 18:00Z is noon on 2026-12-13.
const START = Date.parse('2026-12-13T18:00:00Z');
const SAME_DAY = Date.parse('2026-12-14T09:00:00Z'); // 03:00 local: before the cutoff
const NEXT_DAY = Date.parse('2026-12-14T11:00:00Z'); // 05:00 local: the next business day

/** Beto opens a shift; Ana sells PASTOR x2 and her guest pays with a 5.00 tip; Beto closes. */
async function soldThenClosed() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, BETO], open_orders: [] }));
  let clock = START;
  const tick = () => (clock += 1000);
  const cashier = createShiftCommands(
    () => Promise.resolve(db),
    { staffId: BETO.id, deviceId: DEVICE },
    tick,
  );
  await cashier.open(50000);
  const waiter = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: ANA.id, deviceId: id(901), folioPrefix: 'B', permissions: ['pos.sell', 'pos.pay'] },
    tick,
  );
  const order = await waiter.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  await waiter.pay(order.id, {
    checkId: order.checks[0]?.id ?? '',
    method: 'card',
    amount: order.totals.total,
    tip: 500,
  });
  const before = await readMyShift(db, ANA.id, clock);
  const closed = await cashier.close({
    counted: [{ denomination: centavos(50000), count: 1 }],
    note: null,
  });
  // The server confirmed the sale and the close (nothing waits), then a pull ends.
  await db.batch([{ sql: `DELETE FROM order_pending` }, { sql: `DELETE FROM shift_pending` }]);
  return { db, order, before, closed };
}

const atServer = (ms: number) => ({ ...pullOf('11'), server_time: new Date(ms).toISOString() });

describe('Mi turno counts her business day across cashier closes (#1507)', () => {
  it('keeps her sales and tips after the cashier closes the shift they were taken in', async () => {
    const { db, order, before } = await soldThenClosed();
    expect(before).toMatchObject({ sales: order.totals.total, billsPaid: 1, tips: 500 });
    await applyPull(db, atServer(SAME_DAY));
    const after = await readMyShift(db, ANA.id, SAME_DAY);
    expect(after).toMatchObject({
      hasShift: false,
      sales: order.totals.total,
      billsPaid: 1,
      tips: 500,
      tipsByMethod: [{ method: 'card', amount: 500 }],
    });
  });

  it('the next business day they leave her screen; the tablet keeps the bill a week (TM-1844)', async () => {
    const { db } = await soldThenClosed();
    await applyPull(db, atServer(NEXT_DAY));
    expect(await readMyShift(db, ANA.id, NEXT_DAY)).toMatchObject({ sales: 0, tips: 0 });
    expect(await db.query(`SELECT id FROM pos_order`)).toHaveLength(1);
    // Seven business days later it is gone from the tablet.
    const later = NEXT_DAY + 7 * 24 * 3600 * 1000;
    await applyPull(db, atServer(later));
    expect(await readMyShift(db, ANA.id, later)).toMatchObject({ sales: 0, tips: 0 });
    expect(await db.query(`SELECT id FROM pos_order`)).toEqual([]);
  });

  it('a server clock a day behind keeps them; one further behind keeps none (no pile-up)', async () => {
    const DAY = 24 * 3600 * 1000;
    const kept = await soldThenClosed();
    await applyPull(kept.db, atServer(START - DAY));
    expect(await kept.db.query(`SELECT id FROM pos_order`)).toHaveLength(1);
    const dropped = await soldThenClosed();
    await applyPull(dropped.db, atServer(START - 2 * DAY));
    expect(await dropped.db.query(`SELECT id FROM pos_order`)).toEqual([]);
  });

  it('#1513: a tablet clock days behind the server still counts the server’s day', async () => {
    const DAY = 24 * 3600 * 1000;
    const { db, order } = await soldThenClosed();
    const tablet = SAME_DAY - 3 * DAY; // the tablet's clock, three days slow
    try {
      // two pull answers that agree: the tablet takes the server's clock (`noteServerTime`)
      noteServerTime(new Date(SAME_DAY - 5000).toISOString(), tablet - 5000);
      noteServerTime(new Date(SAME_DAY).toISOString(), tablet);
      await applyPull(db, atServer(SAME_DAY));
      expect(await readMyShift(db, ANA.id, tablet)).toMatchObject({
        sales: order.totals.total,
        tips: 500,
      });
    } finally {
      resetServerClock();
    }
  });

  it('a tablet that downloads a snapshot after the close shows them too', async () => {
    const { db, order, closed } = await soldThenClosed();
    const [row] = await db.query(`SELECT doc FROM pos_order WHERE id = ?`, [order.id]);
    const sold = JSON.parse(String(row?.doc)) as Order;
    const fresh = openTestDb();
    await migrate(fresh);
    await applySnapshot(
      fresh,
      snapshotOf({
        staff: [ANA, BETO],
        open_orders: [],
        open_shifts: [],
        shift_orders: [sold],
        payment_shifts: [closed],
      }),
    );
    expect(await readMyShift(fresh, ANA.id, SAME_DAY)).toMatchObject({
      sales: order.totals.total,
      tips: 500,
    });
  });
});
