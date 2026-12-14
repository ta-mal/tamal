import type { Permission, Shift } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const TABLE_ID = id(401);

function shift(n: number, more: Partial<Shift> = {}): Shift {
  return {
    id: id(n),
    location_id: LOCATION_ID,
    device_id: id(901),
    business_date: '2026-12-13',
    opened_at: T0,
    opened_by: id(300),
    opening_float: centavos(100000),
    status: 'open',
    close: null,
    updated_at: T0,
    flags: [],
    ...more,
  };
}

async function tablet(shifts: Shift[], settings: object = {}) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      open_shifts: shifts,
      settings: { tip_presets_pct: ['10', '15', '20'], ...settings } as never,
    }),
  );
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
  );
  const order = await commands.addDish(
    { orderId: null, tableId: TABLE_ID },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  return { db, commands, order };
}

const checkOf = (order: { checks?: { id: string }[] | undefined }) => order.checks?.[0]?.id ?? '';

describe('taking a payment on the tablet', () => {
  it('saves the payment on the order and queues it to push, in one step', async () => {
    const { db, commands, order } = await tablet([shift(700)]);
    expect(order.totals.total).toBe(5000);
    const paid = await commands.pay(order.id, {
      checkId: checkOf(order),
      method: 'cash',
      amount: 5000,
      tip: 500,
      tendered: 10000,
    });
    expect(paid.payments?.[0]).toMatchObject({
      shift_id: id(700),
      amount: 5000,
      tip: 500,
      change: 4500,
      created_by: ANA.id,
      device_id: WHO.deviceId,
    });
    expect(await readOrder(db, order.id)).toEqual(paid);
    // The dish made revision 1; the payment is the next one.
    expect(await db.query(`SELECT order_id, rev FROM order_pending`)).toEqual([
      { order_id: order.id, rev: 2 },
    ]);
  });

  it('puts the payment in this tablet’s open shift, else the latest one opened', async () => {
    const own = shift(701, { device_id: WHO.deviceId, opened_at: '2026-12-13T12:00:00Z' });
    const later = shift(702, { opened_at: '2026-12-13T17:00:00Z' });
    const mine = await tablet([later, own]);
    const a = await mine.commands.pay(mine.order.id, {
      checkId: checkOf(mine.order),
      method: 'card',
      amount: 1000,
      tip: 0,
      reference: '4242',
    });
    expect(a.payments?.[0]?.shift_id).toBe(id(701));

    const other = await tablet([shift(703, { opened_at: '2026-12-13T09:00:00Z' }), later]);
    const b = await other.commands.pay(other.order.id, {
      checkId: checkOf(other.order),
      method: 'card',
      amount: 1000,
      tip: 0,
      reference: '4242',
    });
    expect(b.payments?.[0]?.shift_id).toBe(id(702));
  });

  it('takes no payment with no open shift, and saves nothing', async () => {
    const { db, commands, order } = await tablet([]);
    await expect(
      commands.pay(order.id, {
        checkId: checkOf(order),
        method: 'cash',
        amount: 1000,
        tip: 0,
        tendered: 1000,
      }),
    ).rejects.toMatchObject({ code: 'no_open_shift' });
    expect((await readOrder(db, order.id))?.payments).toEqual([]);
    expect(await db.query(`SELECT rev FROM order_pending`)).toEqual([{ rev: 1 }]);
  });

  it('refuses an overpayment without touching the order', async () => {
    const { db, commands, order } = await tablet([shift(700)]);
    await expect(
      commands.pay(order.id, {
        checkId: checkOf(order),
        method: 'cash',
        amount: 5001,
        tip: 0,
        tendered: 6000,
      }),
    ).rejects.toMatchObject({ code: 'over_due' });
    expect(await db.query(`SELECT rev FROM order_pending`)).toEqual([{ rev: 1 }]);
  });

  it('reads the tip presets of the location’s settings', async () => {
    const { db } = await tablet([shift(700)]);
    const { readTipPresets } = await import('./queries');
    expect(await readTipPresets(db)).toEqual(['10', '15', '20']);
  });
});
