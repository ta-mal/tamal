import type { Permission } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';

/** #1883 "Nota de mesa" (proposed, recommended default): a note said before the first dish. */
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const TABLE_ID = id(401);

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({}));
  let clock = Date.parse('2026-12-28T18:00:00Z');
  return createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
  );
}

describe('the table note said before the first dish (#1883)', () => {
  it('goes into the write that opens the order, with no clock yet', async () => {
    const commands = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID, note: 'Silla para bebé' },
      { menuItemId: PASTOR.id, qty: 1 },
    );
    expect(order.note).toBe('Silla para bebé');
    expect(order.changed_at?.note ?? null).toBeNull();
  });

  it('fills a joined order with no note, and never overwrites the note it has', async () => {
    const commands = await tablet();
    const first = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: PASTOR.id, qty: 1 },
    );
    const joined = await commands.addDish(
      { orderId: null, tableId: TABLE_ID, note: 'Prisa' },
      { menuItemId: PASTOR.id, qty: 1 },
    );
    expect(joined.id).toBe(first.id);
    expect(joined.note).toBe('Prisa');
    expect(joined.changed_at?.note).not.toBeNull();
    const again = await commands.addDish(
      { orderId: null, tableId: TABLE_ID, note: 'Cumpleaños' },
      { menuItemId: PASTOR.id, qty: 1 },
    );
    expect(again.id).toBe(first.id);
    expect(again.note).toBe('Prisa');
  });

  it('an order with no table never takes one', async () => {
    const commands = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: null, note: 'Prisa' },
      { menuItemId: PASTOR.id, qty: 1 },
    );
    expect(order.note).toBeNull();
  });
});
