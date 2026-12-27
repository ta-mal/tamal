import type { Order, Permission, Shift } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, GRINGA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

/**
 * #1695 (proposed, recommended default, waiter loop r26) "Juntar cuentas": a table of six split
 * by seat; seats 1 and 2 pay their own and leave; the four left split the rest in equal parts.
 */
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};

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

// Seat by seat: $25.00, $65.00, $25.00, $25.00, $25.00, $65.00 ($230.00).
const DISHES = [PASTOR, GRINGA, PASTOR, PASTOR, PASTOR, GRINGA];

async function sixSeats() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_shifts: [SHIFT] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
  );
  let order: Order | null = null;
  for (const [i, dish] of DISHES.entries()) {
    order = await commands.addDish(
      { orderId: order?.id ?? null, tableId: id(401) },
      { menuItemId: dish.id, seat: i + 1 },
    );
  }
  if (order === null) throw new Error('no order');
  const split = await commands.splitBySeat(order.id);
  return { db, commands, split };
}

const bySeq = (order: Order) => [...order.checks].sort((a, b) => a.seq - b.seq);
const owed = (order: Order) =>
  bySeq(order).map((c) => [c.totals.total, c.totals.paid, c.totals.due]);

async function payOwn(
  commands: Awaited<ReturnType<typeof sixSeats>>['commands'],
  order: Order,
  seq: number,
  method: 'cash' | 'card' = 'cash',
): Promise<Order> {
  const check = bySeq(order)[seq - 1];
  return commands.pay(order.id, {
    checkId: check?.id ?? '',
    method,
    amount: check?.totals.due ?? 0,
    tip: 0,
    ...(method === 'cash' ? { tendered: check?.totals.due ?? 0 } : {}),
  });
}

describe('grouping seats to split the rest equally (#1695)', () => {
  it('groups seats 3 to 6 after seats 1 and 2 paid: $55.00... each, paid seats untouched', async () => {
    const { db, commands, split } = await sixSeats();
    let order = await payOwn(commands, split, 1);
    order = await payOwn(commands, order, 2);
    const payments = order.payments;
    const four = bySeq(order)
      .slice(2)
      .map((c) => c.id);
    const grouped = await commands.groupChecks(order.id, four);
    expect(owed(grouped)).toEqual([
      [2500, 2500, 0],
      [6500, 6500, 0],
      [3500, 0, 3500],
      [3500, 0, 3500],
      [3500, 0, 3500],
      [3500, 0, 3500],
    ]);
    expect(grouped.payments).toEqual(payments);
    expect(grouped.split_mode).toBe('by_seat');
    expect(grouped.checks.map((c) => c.id)).toEqual(order.checks.map((c) => c.id));
    const saved = await readOrder(db, order.id);
    expect(saved && owed(saved)).toEqual(owed(grouped));
    expect(grouped.events?.at(-1)?.kind).toBe('split_changed');
  });

  it('rounds the group once: three seats owing $115.00 pay 38.34, 38.33, 38.33', async () => {
    const { commands, split } = await sixSeats();
    let order = split;
    for (const seq of [1, 2, 3]) order = await payOwn(commands, order, seq);
    const three = bySeq(order)
      .slice(3)
      .map((c) => c.id);
    const grouped = await commands.groupChecks(order.id, three);
    expect(
      bySeq(grouped)
        .slice(3)
        .map((c) => c.totals.due),
    ).toEqual([3834, 3833, 3833]);
  });

  it('takes the group by card and cash, one part each, and closes the table', async () => {
    const { commands, split } = await sixSeats();
    let order = await payOwn(commands, split, 1);
    order = await payOwn(commands, order, 2);
    order = await commands.groupChecks(
      order.id,
      bySeq(order)
        .slice(2)
        .map((c) => c.id),
    );
    order = await payOwn(commands, order, 3, 'card');
    for (const seq of [4, 5]) order = await payOwn(commands, order, seq);
    expect(order.status).toBe('open');
    order = await payOwn(commands, order, 6);
    expect(order.status).toBe('closed');
    expect((order.payments ?? []).map((x) => [x.method, x.amount])).toEqual([
      ['cash', 2500],
      ['cash', 6500],
      ['card', 3500],
      ['cash', 3500],
      ['cash', 3500],
      ['cash', 3500],
    ]);
  });

  it('never groups a check with a payment standing, and nothing changes', async () => {
    const { commands, split } = await sixSeats();
    const order = await payOwn(commands, split, 1);
    const ids = bySeq(order)
      .slice(0, 3)
      .map((c) => c.id);
    await expect(commands.groupChecks(order.id, ids)).rejects.toMatchObject({
      code: 'group_check_paid',
    });
  });
});
