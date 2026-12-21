import { centavos, type Permission, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readMyShift } from './myShift';
import { readOrder } from './queries';

// #1287: "Deshacer cobro": the person who took a whole cash payment takes it back, no PIN.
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

async function charged(method: 'cash' | 'card' = 'cash', part = false, who = WHO) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_shifts: [SHIFT], staff: [ANA] }));
  const time = { now: Date.parse('2026-12-13T18:00:00Z') };
  const make = (by: typeof WHO) =>
    createOrderCommands(
      () => Promise.resolve(db),
      by,
      () => (time.now += 1000),
      () => ({ print: () => Promise.resolve({ ok: true }) }),
    );
  const commands = make(who);
  const order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  const due = order.totals.due;
  const closed = await commands.pay(order.id, {
    checkId: order.checks[0]?.id ?? '',
    method,
    amount: part ? due - 1000 : due,
    tip: 0,
    ...(method === 'cash' ? { tendered: part ? due - 1000 : due } : { reference: '1234' }),
  });
  return { db, commands, closed, time, make };
}

describe('Deshacer cobro (#1287)', () => {
  it('takes the whole cash payment back with no PIN, reopens the table and owes the money again', async () => {
    const { db, commands, closed } = await charged();
    expect(closed.status).toBe('closed');
    const paymentId = closed.payments?.[0]?.id ?? '';
    const after = await commands.undoCharge(closed.id, paymentId);
    expect(after.status).toBe('open');
    expect(after.reopen_count).toBe(1);
    // Nothing is deleted: the payment stays, reversed by its own taker, nobody authorizing.
    expect(after.payments).toHaveLength(1);
    expect(after.payments?.[0]?.reversal).toMatchObject({
      by: ANA.id,
      authorized_by: null,
      authorization_proof: null,
      reason_code: 'undo_charge',
    });
    expect(after.totals.paid).toBe(0);
    expect(after.totals.due).toBe(closed.totals.total);
    // The audit trail: a reopened event of the same instant that names the payment.
    const event = after.events?.find((e) => e.kind === 'reopened');
    expect(event).toMatchObject({
      by: ANA.id,
      authorized_by: null,
      reason_code: 'undo_charge',
      data: { cycle: 1, payment_id: paymentId },
    });
    expect(event?.at).toBe(after.payments?.[0]?.reversal?.at);
    // On the disk and open again, so the table is taken and it is not closed again by the save.
    expect((await readOrder(db, closed.id))?.status).toBe('open');
  });

  it('leaves the payment out of "Mi turno" and the shift\'s expected cash', async () => {
    const { db, commands, closed } = await charged();
    const before = await readMyShift(db, ANA.id);
    expect(before.billsPaid).toBe(1);
    expect(before.sales).toBe(closed.totals.total);
    await commands.undoCharge(closed.id, closed.payments?.[0]?.id ?? '');
    const after = await readMyShift(db, ANA.id);
    expect(after.billsPaid).toBe(0);
    expect(after.sales).toBe(0);
    // The table is open again and owes the whole check.
    expect(after.open.map((t) => t.owed)).toEqual([closed.totals.total]);
  });

  it('can be split again after the undo (#1301)', async () => {
    const { commands, closed } = await charged();
    await commands.undoCharge(closed.id, closed.payments?.[0]?.id ?? '');
    const split = await commands.splitEqual(closed.id, 3);
    expect(split.checks).toHaveLength(3);
    expect(split.checks.reduce((sum, c) => sum + c.totals.total, 0)).toBe(closed.totals.total);
    const by = await commands.unsplit(closed.id);
    expect(by.checks).toHaveLength(1);
  });

  it('is refused after the window', async () => {
    const { commands, closed, time } = await charged();
    time.now += 11_000;
    await expect(
      commands.undoCharge(closed.id, closed.payments?.[0]?.id ?? ''),
    ).rejects.toMatchObject({
      code: 'undo_expired',
    });
  });

  it('is refused for a card payment, a part payment and a payment of somebody else', async () => {
    const card = await charged('card');
    await expect(
      card.commands.undoCharge(card.closed.id, card.closed.payments?.[0]?.id ?? ''),
    ).rejects.toMatchObject({ code: 'undo_not_cash' });
    const part = await charged('cash', true);
    expect(part.closed.status).toBe('open');
    await expect(
      part.commands.undoCharge(part.closed.id, part.closed.payments?.[0]?.id ?? ''),
    ).rejects.toMatchObject({ code: 'undo_not_closed' });
    const other = await charged();
    const stranger = other.make({ ...WHO, staffId: id(399) });
    await expect(
      stranger.undoCharge(other.closed.id, other.closed.payments?.[0]?.id ?? ''),
    ).rejects.toMatchObject({ code: 'undo_not_yours' });
  });

  it('is refused for a payment that did not close the bill, though the bill is closed', async () => {
    const { commands, closed } = await charged('cash', true);
    const first = closed.payments?.[0]?.id ?? '';
    const rest = await commands.pay(closed.id, {
      checkId: closed.checks[0]?.id ?? '',
      method: 'cash',
      amount: closed.totals.due,
      tip: 0,
      tendered: closed.totals.due,
    });
    expect(rest.status).toBe('closed');
    await expect(commands.undoCharge(closed.id, first)).rejects.toMatchObject({
      code: 'undo_not_last',
    });
    // The payment that closed it can be undone.
    const last = rest.payments?.find((p) => p.id !== first)?.id ?? '';
    expect((await commands.undoCharge(closed.id, last)).status).toBe('open');
  });

  it('works offline: it only writes to the tablet and waits to be pushed', async () => {
    const { db, commands, closed } = await charged();
    await commands.undoCharge(closed.id, closed.payments?.[0]?.id ?? '');
    const [pending] = await db.query(`SELECT rev FROM order_pending WHERE order_id = ?`, [
      closed.id,
    ]);
    expect(Number(pending?.rev)).toBeGreaterThan(1);
  });

  it('cannot be done twice', async () => {
    const { commands, closed } = await charged();
    const paymentId = closed.payments?.[0]?.id ?? '';
    await commands.undoCharge(closed.id, paymentId);
    await expect(commands.undoCharge(closed.id, paymentId)).rejects.toMatchObject({
      code: 'undo_not_closed',
    });
  });
});
