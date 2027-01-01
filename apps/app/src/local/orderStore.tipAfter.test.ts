import { centavos, type Permission, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { myShiftOf } from './myShift';
import { createOrderCommands, PosError } from './orderStore';
import { readOrder } from './queries';
import { localShiftReport } from './shiftReport';

/**
 * #2043 (proposed, waiter loop r106): "Agregar propina" as a command of the tablet. One tip-only
 * payment on the closed bill, into this tablet's open shift, saved and queued to push like any
 * payment; the corte and Mi turno count it as a tip, never as a sale or a ticket.
 */
const DEVICE = id(900);
const SHIFT: Shift = {
  id: id(700),
  location_id: LOCATION_ID,
  device_id: DEVICE,
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };
const PAY: Permission[] = ['pos.sell', 'pos.pay'];

/** Ana sells four $25.00 tacos ($100.00) and charges them by card with no tip. */
async function paidByCard(shifts: Shift[] = [SHIFT]) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_shifts: shifts, staff: [ANA] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commandsOf = (permissions: Permission[], collectsAtTable = false) =>
    createOrderCommands(
      () => Promise.resolve(db),
      { staffId: ANA.id, deviceId: DEVICE, folioPrefix: 'A', permissions, collectsAtTable },
      () => (clock += 1000),
      () => driver,
    );
  const commands = commandsOf(PAY);
  const order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 4 },
  );
  const checkId = order.checks[0]?.id ?? '';
  const closed =
    shifts.length === 0
      ? order
      : await commands.pay(order.id, { checkId, method: 'card', amount: 10000, tip: 0 });
  return { db, commands, commandsOf, closed, checkId };
}

const codeOf = (error: unknown) => (error instanceof PosError ? error.code : String(error));

describe('Agregar propina (#2043)', () => {
  it('adds the tip to the closed bill, saved and queued to push, the bill still closed', async () => {
    const { db, commands, closed, checkId } = await paidByCard();
    expect(closed.status).toBe('closed');
    await db.query(`DELETE FROM order_pending`); // as if the charge already reached the server

    const after = await commands.tipAfter(closed.id, { checkId, method: 'card', tip: 1500 });

    expect(after.status).toBe('closed');
    expect(after.payments).toHaveLength(2);
    expect(after.payments?.[1]).toMatchObject({
      method: 'card',
      amount: 0,
      tip: 1500,
      shift_id: SHIFT.id,
      created_by: ANA.id,
    });
    expect(after.totals).toMatchObject({ total: 10000, paid: 10000, due: 0, tip: 1500 });
    expect((await readOrder(db, closed.id))?.payments).toHaveLength(2);
    expect(await db.query(`SELECT order_id FROM order_pending`)).toEqual([{ order_id: closed.id }]);
  });

  it('the corte counts it in tips, never in sales or tickets; Mi turno gives it to the waiter', async () => {
    const { commands, closed, checkId } = await paidByCard();
    const after = await commands.tipAfter(closed.id, { checkId, method: 'card', tip: 1500 });
    const corte = (order: typeof closed) =>
      localShiftReport({
        shift: SHIFT,
        shifts: [SHIFT],
        orders: [order],
        movements: [],
        names: {},
        locationName: 'Centro',
      });
    const before = corte(closed);
    const now = corte(after);
    expect(now.tips - before.tips).toBe(1500);
    expect(now.net_sales).toBe(before.net_sales);
    expect(now.orders_closed).toBe(before.orders_closed);
    const card = now.by_method.find((m) => m.method === 'card');
    expect(card).toMatchObject({ amount: 10000, tips: 1500 });

    const mine = (order: typeof closed) =>
      myShiftOf({
        orders: [order],
        shifts: [SHIFT],
        staffId: ANA.id,
        locationId: LOCATION_ID,
        today: '2026-12-13',
        pendingOrderIds: new Set(),
      });
    expect(mine(after).tips).toBe(1500);
    expect(mine(after).tipsByMethod).toEqual([{ method: 'card', amount: 1500 }]);
    expect(mine(after).sales).toBe(mine(closed).sales);
  });

  it('cash at the register stays in the drawer; a waiter who collects at the table keeps it', async () => {
    const { commands, commandsOf, closed, checkId } = await paidByCard();
    const drawer = await commands.tipAfter(closed.id, { checkId, method: 'cash', tip: 1000 });
    expect(drawer.payments?.[1]).toMatchObject({ method: 'cash', tendered: 1000, change: 0 });
    expect(drawer.payments?.[1]).not.toHaveProperty('at_table');

    const waiter = commandsOf(PAY, true);
    const kept = await waiter.tipAfter(closed.id, { checkId, method: 'cash', tip: 500 });
    expect(kept.payments?.[2]).toMatchObject({ method: 'cash', tip: 500, at_table: true });
  });

  it('needs pos.pay and an open shift on this tablet', async () => {
    const { commandsOf, closed, checkId } = await paidByCard();
    const seller = commandsOf(['pos.sell']);
    expect(
      codeOf(
        await seller
          .tipAfter(closed.id, { checkId, method: 'card', tip: 100 })
          .catch((e: unknown) => e),
      ),
    ).toBe('pay_permission_missing');

    const noShift = await paidByCard([]);
    // A bill closed elsewhere, read on a tablet whose drawer is not open.
    const onDevice = { ...noShift.closed, status: 'closed' as const };
    await noShift.db.query(`UPDATE pos_order SET status = 'closed', doc = ? WHERE id = ?`, [
      JSON.stringify(onDevice),
      onDevice.id,
    ]);
    expect(
      codeOf(
        await noShift.commands
          .tipAfter(onDevice.id, { checkId: noShift.checkId, method: 'card', tip: 100 })
          .catch((e: unknown) => e),
      ),
    ).toBe('no_open_shift_tip');
  });

  it('a tip over 30 % needs a person who may discount (no PIN here)', async () => {
    const { commands, commandsOf, closed, checkId } = await paidByCard();
    expect(
      codeOf(
        await commands
          .tipAfter(closed.id, { checkId, method: 'card', tip: 3001 })
          .catch((e: unknown) => e),
      ),
    ).toBe('big_tip_after');
    const manager = commandsOf([...PAY, 'pos.discount']);
    const allowed = await manager.tipAfter(closed.id, { checkId, method: 'card', tip: 3001 });
    expect(allowed.totals.tip).toBe(3001);
  });
});
