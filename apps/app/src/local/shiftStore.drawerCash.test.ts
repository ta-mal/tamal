import { centavos, type PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, PASTOR, snapshotOf } from './fixtures.testing';
import { readMyShift } from './myShift';
import { createOrderCommands } from './orderStore';
import { readShiftReport } from './shiftReport';
import { createShiftCommands, readCashDesk } from './shiftStore';

/**
 * #1632 (proposed, recommended default "como-tarjeta", waiter loop r16): where waiters collect, a
 * cash tip the cashier takes at the register on a waiter's table is owed to her like her card
 * tips: Caja lists it on her row, the one tap ("Pagar") pays it from the drawer as a
 * `tip_payout`, her Mi turno says it is in the drawer, the close waits for it, and the corte
 * says what was owed and paid. The drawer holds the tip until it is paid out.
 */
const BETO: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};
const DEVICE = id(900);
const NOW = Date.parse('2026-12-13T18:30:00Z');
const FLOAT = 50000;
const SALE = 3000;
const TIP = 300;

/** Ana's table, charged by Beto at the register: 30.00 in cash with a 3.00 tip. */
async function chargedAtTheRegister(collect = true) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  const base = snapshotOf({ staff: [ANA, BETO], open_orders: [] });
  await applySnapshot(db, {
    ...base,
    location: { ...base.location, ...(collect ? { waiters_collect: true } : {}) },
  });
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const tick = () => (clock += 1000);
  const cashier = createShiftCommands(
    () => Promise.resolve(db),
    { staffId: BETO.id, deviceId: DEVICE },
    tick,
  );
  const shift = await cashier.open(FLOAT);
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
  const register = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: BETO.id, deviceId: DEVICE, folioPrefix: 'A', permissions: BETO.permissions },
    tick,
  );
  const order = await waiter.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  const paid = await register.pay(order.id, {
    checkId: order.checks[0]?.id ?? '',
    method: 'cash',
    amount: SALE,
    tip: TIP,
    tendered: 5000,
  });
  const payId = paid.payments?.at(-1)?.id ?? '';
  return { db, cashier, shift, payId };
}

describe('a cash tip taken at the register on a waiter’s table (#1632)', () => {
  it('Caja lists it on her row and the drawer holds it; her Mi turno says it is in the drawer', async () => {
    const { db, payId } = await chargedAtTheRegister();
    const desk = await readCashDesk(db, DEVICE, NOW);
    expect(desk?.handIns).toEqual([]);
    expect(desk?.tipsOwed).toEqual([
      {
        staffId: ANA.id,
        name: 'Ana',
        amount: TIP,
        card: 0,
        cash: TIP,
        transfer: 0,
        other: 0,
        owed: [{ id: payId, tip: TIP }],
      },
    ]);
    expect(desk?.tipsOwedHere).toBe(TIP);
    expect(desk?.expected).toBe(FLOAT + SALE + TIP);
    expect(await readMyShift(db, ANA.id, NOW)).toMatchObject({
      collects: true,
      cashTipsKept: 0,
      drawerCashTipsOwed: TIP,
      drawerCashTipsPaid: 0,
    });
  });

  it('one tap pays it from the drawer as a tip payout; the corte shows it owed, then paid', async () => {
    const { db, cashier, shift, payId } = await chargedAtTheRegister();
    const before = await readShiftReport(db, shift.id);
    expect(before?.report).toMatchObject({
      tips: TIP,
      tips_owed_to_waiters: TIP,
      tips_paid_to_waiters: 0,
      expected_cash: FLOAT + SALE + TIP,
    });
    const payout = await cashier.receiveHandIn(ANA.id);
    expect(payout).toMatchObject({
      kind: 'tip_payout',
      amount: TIP,
      from_staff_id: ANA.id,
      covers_payment_ids: [payId],
      created_by: BETO.id,
    });
    const desk = await readCashDesk(db, DEVICE, NOW);
    expect(desk?.tipsOwed).toEqual([]);
    expect(desk?.expected).toBe(FLOAT + SALE);
    expect(await readMyShift(db, ANA.id, NOW)).toMatchObject({
      drawerCashTipsOwed: 0,
      drawerCashTipsPaid: TIP,
    });
    const after = await readShiftReport(db, shift.id);
    expect(after?.report).toMatchObject({
      tips_owed_to_waiters: 0,
      tips_paid_to_waiters: TIP,
      expected_cash: FLOAT + SALE,
    });
    await expect(cashier.receiveHandIn(ANA.id)).rejects.toMatchObject({
      code: 'nothing_to_receive',
    });
  });

  it('the cashier cannot close while it is owed; once paid she can', async () => {
    const { db, cashier } = await chargedAtTheRegister();
    const count = [{ denomination: centavos(50000), count: 1 }];
    await expect(cashier.close({ counted: count, note: null })).rejects.toMatchObject({
      code: 'hand_ins_pending',
    });
    await cashier.receiveHandIn(ANA.id);
    await expect(cashier.close({ counted: count, note: null })).resolves.toMatchObject({
      status: 'closed',
    });
    expect((await readCashDesk(db, DEVICE, NOW))?.shift.status ?? 'closed').toBe('closed');
  });

  it('where waiters do not collect, it stays the drawer’s as before', async () => {
    const { db, shift } = await chargedAtTheRegister(false);
    expect((await readCashDesk(db, DEVICE, NOW))?.tipsOwed).toEqual([]);
    expect((await readShiftReport(db, shift.id))?.report.tips_owed_to_waiters).toBe(0);
  });
});
