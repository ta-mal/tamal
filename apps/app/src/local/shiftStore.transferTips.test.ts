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
import { owedByDrawer } from './tipPayout';

/**
 * #1708 (proposed, recommended default "spei-caja", waiter loop r27): where waiters collect, a tip
 * a guest paid by transfer (SPEI) is the waiter's like a card tip: Caja lists it on her row as
 * "por transferencia", the one tap pays it from the drawer as a `tip_payout`, her Mi turno says
 * the cashier pays it, the close waits for it, and the corte says what was owed and paid. So is a
 * tip on "Otro" (a vale). The transfer itself is never in the drawer. The server's
 * `tamal_pos_core.tip_payout.owed_by_drawer`.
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
const SALE = 2500;
const TIP = 250;

/** Ana charges her own table on her phone by `method`: 25.00 with a 2.50 tip. */
async function paidBy(method: 'transfer' | 'other', collect = true) {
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
  const order = await waiter.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 1 },
  );
  const paid = await waiter.pay(order.id, {
    checkId: order.checks[0]?.id ?? '',
    method,
    amount: SALE,
    tip: TIP,
    reference: method === 'transfer' ? 'MBAN01002312270012345678' : 'Vale 123',
  });
  const payId = paid.payments?.at(-1)?.id ?? '';
  return { db, cashier, shift, payId, paid };
}

describe('a tip paid by transfer (#1708)', () => {
  it('Caja lists it on her row as a transfer tip; her Mi turno says the cashier pays it', async () => {
    const { db, payId, paid } = await paidBy('transfer');
    const pay = paid.payments?.at(-1);
    expect(pay !== undefined && owedByDrawer(pay, paid)).toBe(true);
    const desk = await readCashDesk(db, DEVICE, NOW);
    expect(desk?.handIns).toEqual([]);
    expect(desk?.tipsOwed).toEqual([
      {
        staffId: ANA.id,
        name: 'Ana',
        amount: TIP,
        card: 0,
        cash: 0,
        transfer: TIP,
        other: 0,
        owed: [{ id: payId, tip: TIP }],
      },
    ]);
    expect(desk?.tipsOwedHere).toBe(TIP);
    // the transfer is in the bank: the drawer holds only the float
    expect(desk?.expected).toBe(FLOAT);
    expect(await readMyShift(db, ANA.id, NOW)).toMatchObject({
      collects: true,
      cashTipsKept: 0,
      cardTipsOwed: 0,
      transferTipsOwed: TIP,
      transferTipsPaid: 0,
      otherTipsOwed: 0,
    });
  });

  it('one tap pays it from the drawer; the corte shows it owed, then paid', async () => {
    const { db, cashier, shift, payId } = await paidBy('transfer');
    const before = await readShiftReport(db, shift.id);
    expect(before?.report).toMatchObject({
      tips: TIP,
      tips_owed_to_waiters: TIP,
      tips_paid_to_waiters: 0,
      expected_cash: FLOAT,
    });
    const payout = await cashier.receiveHandIn(ANA.id);
    expect(payout).toMatchObject({
      kind: 'tip_payout',
      amount: TIP,
      from_staff_id: ANA.id,
      covers_payment_ids: [payId],
    });
    const desk = await readCashDesk(db, DEVICE, NOW);
    expect(desk?.tipsOwed).toEqual([]);
    expect(desk?.expected).toBe(FLOAT - TIP);
    expect(await readMyShift(db, ANA.id, NOW)).toMatchObject({
      transferTipsOwed: 0,
      transferTipsPaid: TIP,
    });
    expect((await readShiftReport(db, shift.id))?.report).toMatchObject({
      tips_owed_to_waiters: 0,
      tips_paid_to_waiters: TIP,
      expected_cash: FLOAT - TIP,
    });
  });

  it('the cashier cannot close while it is owed; once paid she can', async () => {
    const { cashier } = await paidBy('transfer');
    const count = [{ denomination: centavos(20000), count: 2 }];
    await expect(cashier.close({ counted: count, note: null })).rejects.toMatchObject({
      code: 'hand_ins_pending',
    });
    await cashier.receiveHandIn(ANA.id);
    await expect(cashier.close({ counted: count, note: null })).resolves.toMatchObject({
      status: 'closed',
    });
  });

  it('a tip on Otro (a vale) is owed the same way, on its own line', async () => {
    const { db, payId } = await paidBy('other');
    const desk = await readCashDesk(db, DEVICE, NOW);
    expect(desk?.tipsOwed).toMatchObject([
      { amount: TIP, card: 0, cash: 0, transfer: 0, other: TIP, owed: [{ id: payId, tip: TIP }] },
    ]);
    expect(await readMyShift(db, ANA.id, NOW)).toMatchObject({
      transferTipsOwed: 0,
      otherTipsOwed: TIP,
      otherTipsPaid: 0,
    });
  });

  it('where waiters do not collect, nothing is owed as before', async () => {
    const { db, shift } = await paidBy('transfer', false);
    expect((await readCashDesk(db, DEVICE, NOW))?.tipsOwed).toEqual([]);
    expect((await readShiftReport(db, shift.id))?.report.tips_owed_to_waiters).toBe(0);
  });
});
