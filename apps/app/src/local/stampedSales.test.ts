import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PosStaff } from '@tamal/api-client';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, PASTOR, snapshotOf } from './fixtures.testing';
import { readMyShift } from './myShift';
import { createOrderCommands } from './orderStore';
import { noteServerTime, resetServerClock, stampNow, startStamping } from './serverClock';
import { createShiftCommands } from './shiftStore';

/**
 * TM-2153: a tablet 27 h ahead sells on today's business day (the order commands run on
 * `stampNow`), and a bill already dated after today (a fast clock before the gap was known)
 * still counts in Mi turno, in step with what she owes the cashier.
 */
const SERVER = Date.parse('2026-12-13T18:00:00Z'); // noon on 2026-12-13 in the fixtures' location
const HOUR = 3_600_000;
const FAST = SERVER + 27 * HOUR; // the tablet's own clock: the 15th
const DEVICE = id(900);
const CASHIER: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};

afterEach(() => {
  resetServerClock();
  vi.useRealTimers();
});

async function sold(clock: () => number) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, CASHIER], open_orders: [] }));
  await createShiftCommands(
    () => Promise.resolve(db),
    { staffId: CASHIER.id, deviceId: DEVICE },
    clock,
  ).open(50000);
  const waiter = createOrderCommands(
    () => Promise.resolve(db),
    {
      staffId: ANA.id,
      deviceId: id(901),
      folioPrefix: 'B',
      permissions: ['pos.sell', 'pos.pay'],
      collectsAtTable: true,
    },
    clock,
  );
  const order = await waiter.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  await waiter.pay(order.id, {
    checkId: order.checks[0]?.id ?? '',
    method: 'cash',
    amount: order.totals.total,
    tendered: order.totals.total,
    tip: 0,
  });
  return { db, order };
}

describe('a tablet 27 h ahead sells today (TM-2153)', () => {
  it('stamps the order with the server clock once the gap is known at the PIN', async () => {
    vi.useFakeTimers({ now: FAST });
    noteServerTime(new Date(SERVER).toISOString(), FAST);
    noteServerTime(new Date(SERVER).toISOString(), FAST);
    startStamping();
    const { order } = await sold(stampNow);
    expect(Math.abs(Date.parse(order.opened_at) - SERVER)).toBeLessThan(60_000);
    expect(order.business_date).toBe('2026-12-13');
  });

  it('a tablet stamping with its own clock files the sale on the 15th (the old way)', async () => {
    const { order } = await sold(() => FAST);
    expect(order.business_date).toBe('2026-12-14');
  });

  it('Mi turno counts a bill dated after today, as the cash she owes the cashier', async () => {
    const { db, order } = await sold(() => FAST);
    const mine = await readMyShift(db, ANA.id, SERVER);
    expect(mine.sales).toBe(order.totals.total);
    expect(mine.billsPaid).toBe(1);
    // "Mis ventas" and "Entrega al cajero" agree: the cash she took is the sale she shows
    expect(mine.toHandIn).toBe(mine.sales);
    expect(mine.sales).toBeGreaterThan(0);
  });
});
