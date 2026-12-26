import { centavos, type PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { createShiftCommands, readCashDesk } from './shiftStore';

/**
 * #1474 (proposed, recommended default): the cash a waiter still holds at the close. The cashier
 * receives it on the close sheet; a close that leaves some is a manager's (`pos.reopen`), and it
 * says what it leaves (`ShiftClose.hand_ins_left`), so her Mi turno keeps showing it.
 */
const BETO: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};
const GERENTE: PosStaff = {
  ...ANA,
  id: id(302),
  display_name: 'Gerente',
  role: 'manager',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement', 'pos.reopen', 'pos.void'],
};
const DEVICE = id(900);
const COUNT = [{ denomination: centavos(50000), count: 1 }];

async function anaCharged(gerente: PosStaff = GERENTE) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, BETO, gerente], open_orders: [] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const tick = () => (clock += 1000);
  const commandsOf = (who: PosStaff) =>
    createShiftCommands(() => Promise.resolve(db), { staffId: who.id, deviceId: DEVICE }, tick);
  const cashier = commandsOf(BETO);
  await cashier.open(50000);
  const waiter = createOrderCommands(
    () => Promise.resolve(db),
    {
      staffId: ANA.id,
      deviceId: id(901),
      folioPrefix: 'B',
      permissions: ['pos.sell', 'pos.pay'],
      collectsAtTable: true,
    },
    tick,
  );
  const order = await waiter.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  await waiter.pay(order.id, {
    checkId: order.checks[0]?.id ?? '',
    method: 'cash',
    amount: 3000,
    tip: 500,
    tendered: 3500,
  });
  return { db, cashier, manager: commandsOf(gerente) };
}

describe('cash a waiter still holds at the close (#1474)', () => {
  it('a cashier cannot close while a waiter still holds cash, and nothing is saved', async () => {
    const { db, cashier } = await anaCharged();
    await expect(cashier.close({ counted: COUNT, note: null })).rejects.toMatchObject({
      code: 'hand_ins_pending',
    });
    expect((await readCashDesk(db, DEVICE))?.shift.status).toBe('open');
  });

  it('once received, the cashier closes and the close leaves nothing', async () => {
    const { cashier } = await anaCharged();
    await cashier.receiveHandIn(ANA.id);
    const closed = await cashier.close({ counted: COUNT, note: null });
    // #1576: the 30.00 sale; her 5.00 cash tip is hers
    expect(closed.close?.expected_cash).toBe(53000);
    expect(closed.close?.hand_ins_left).toBeUndefined();
  });

  it('Recibir names the payments it covers (#1475), so a later refund reads right', async () => {
    const { db, cashier } = await anaCharged();
    const paid = (await db.query(`SELECT doc FROM pos_order`)).flatMap(
      (r) => (JSON.parse(String(r.doc)) as { payments: { id: string }[] }).payments,
    );
    const got = await cashier.receiveHandIn(ANA.id);
    expect(got).toMatchObject({
      kind: 'cash_in',
      amount: 3000,
      from_staff_id: ANA.id,
      covers_payment_ids: paid.map((p) => p.id),
    });
  });

  it('a manager may close leaving it, and the close says what it leaves', async () => {
    const { manager } = await anaCharged();
    const closed = await manager.close({ counted: COUNT, note: null });
    expect(closed.close).toMatchObject({
      by: GERENTE.id,
      expected_cash: 50000,
      hand_ins_left: [{ staff_id: ANA.id, amount: 3000 }],
    });
  });

  it('the close lists her payments with their worth (#1521)', async () => {
    const { db, manager } = await anaCharged();
    const [paid] = (await db.query(`SELECT doc FROM pos_order`)).flatMap(
      (r) => (JSON.parse(String(r.doc)) as { payments: { id: string }[] }).payments,
    );
    const closed = await manager.close({ counted: COUNT, note: null });
    expect(closed.close?.hand_ins_left).toEqual([
      {
        staff_id: ANA.id,
        amount: 3000,
        payments: [{ payment_id: paid?.id, amount: 3000 }],
        short: 0,
        spare: 0,
      },
    ]);
  });

  it('a manager no longer active cannot close leaving it', async () => {
    const { db, manager } = await anaCharged({ ...GERENTE, is_active: false });
    // refused before it reaches the hand-ins: an inactive person may not close at all
    await expect(manager.close({ counted: COUNT, note: null })).rejects.toMatchObject({
      code: 'permission_missing',
    });
    expect((await readCashDesk(db, DEVICE))?.shift.status).toBe('open');
  });
});
