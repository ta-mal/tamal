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
const NO_SELL = { ...WHO, permissions: ['pos.pay'] as Permission[] };
const TABLE_ID = id(401);

const SHIFT: Shift = {
  id: id(700),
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
};

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_shifts: [SHIFT] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const make = (who: typeof WHO) =>
    createOrderCommands(
      () => Promise.resolve(db),
      who,
      () => (clock += 1000),
    );
  const commands = make(WHO);
  const order = await commands.addDish(
    { orderId: null, tableId: TABLE_ID },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  return { db, order, commands, make };
}

const missing = { code: 'sell_permission_missing' };

describe('who may sell (pos.sell)', () => {
  it('refuses every selling command from a person without pos.sell and saves nothing', async () => {
    const { db, order, make } = await tablet();
    const person = make(NO_SELL);
    const lineId = order.lines?.[0]?.id ?? '';
    const before = await db.query(`SELECT rev FROM order_pending`);
    const orders = await db.query(`SELECT id FROM pos_order`);

    await expect(
      person.addDish({ orderId: order.id, tableId: null }, { menuItemId: PASTOR.id, qty: 1 }),
    ).rejects.toMatchObject(missing);
    await expect(
      person.addDish({ orderId: null, tableId: id(402) }, { menuItemId: PASTOR.id, qty: 1 }),
    ).rejects.toMatchObject(missing);
    await expect(
      person.replaceDish(order.id, lineId, { menuItemId: PASTOR.id, qty: 3 }),
    ).rejects.toMatchObject(missing);
    await expect(person.removeDish(order.id, lineId)).rejects.toMatchObject(missing);
    await expect(person.splitEqual(order.id, 2)).rejects.toMatchObject(missing);
    await expect(person.splitByItem(order.id, 2, { [lineId]: 0 })).rejects.toMatchObject(missing);
    await expect(person.unsplit(order.id)).rejects.toMatchObject(missing);
    await expect(person.printBill(order.id)).rejects.toMatchObject(missing);
    await expect(person.sendOrder(order.id)).rejects.toMatchObject(missing);

    const after = await readOrder(db, order.id);
    expect(after).toEqual(order);
    expect(await db.query(`SELECT rev FROM order_pending`)).toEqual(before);
    expect(await db.query(`SELECT id FROM pos_order`)).toEqual(orders);
  });

  it('wipes a manager proof key even when the sale is refused for a missing pos.sell (#838 item 6)', async () => {
    const { order, make } = await tablet();
    const person = make(NO_SELL);
    const lineId = order.lines?.[0]?.id ?? '';
    const approval = () => ({
      staffId: id(300),
      keys: { proofKey: new Uint8Array(32).fill(7) },
    });
    const added = approval();
    await expect(
      person.addDish(
        { orderId: order.id, tableId: null },
        { menuItemId: PASTOR.id, priceApproval: added },
      ),
    ).rejects.toMatchObject(missing);
    expect(added.keys.proofKey.every((b) => b === 0)).toBe(true);
    const replaced = approval();
    await expect(
      person.replaceDish(order.id, lineId, { menuItemId: PASTOR.id, priceApproval: replaced }),
    ).rejects.toMatchObject(missing);
    expect(replaced.keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('still lets a person with pos.sell and no pos.pay sell', async () => {
    const { order, make } = await tablet();
    const waiter = make({ ...WHO, permissions: ['pos.sell'] as Permission[] });
    const next = await waiter.addDish(
      { orderId: order.id, tableId: null },
      { menuItemId: PASTOR.id, qty: 1 },
    );
    expect(next.lines).toHaveLength(2);
    await expect(waiter.splitEqual(order.id, 2)).resolves.toBeDefined();
  });
});
