import { centavos, type PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import type { PinKeys } from '../pin/pinCrypto';
import { applySnapshot } from './apply';
import { migrate } from '../db/schema';
import { ANA, id, PASTOR, snapshotOf } from './fixtures.testing';
import { readMyShift } from './myShift';
import { createOrderCommands } from './orderStore';
import { readShiftReport, shiftReportLines } from './shiftReport';
import { createShiftCommands, readCashDesk } from './shiftStore';

/**
 * #1592 (proposed, recommended default "pagada-sin-ganar"): Ana's card tip, paid to her at Caja
 * ("Pagar"), and then the card payment reversed by a manager. The tip stays paid and is owed to
 * nobody again; Caja lists it for the manager, Ana's Mi turno says it in words, and the corte
 * prints it as paid and reversed.
 */
const BETO: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};
const MANAGER = id(302);
const DEVICE = id(900);
const NOW = Date.parse('2026-12-13T18:30:00Z');
const FLOAT = 50000;
const CARD = 2000;
const TIP = 300;

/**
 * Security review round 1: Beto closes his drawer the night Ana's tip is paid; the next day he
 * opens another, and the card payment of her table (still open) is reversed then. Its tip was
 * paid the day before, by a shift now closed: the refund's day is what puts it on today's Caja
 * and her Mi turno.
 */
async function paidYesterdayReversedToday() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  const base = snapshotOf({ staff: [ANA, BETO], open_orders: [] });
  await applySnapshot(db, { ...base, location: { ...base.location, waiters_collect: true } });
  let clock = Date.parse('2026-12-12T18:00:00Z');
  const tick = () => (clock += 1000);
  const cashier = createShiftCommands(
    () => Promise.resolve(db),
    { staffId: BETO.id, deviceId: DEVICE },
    tick,
  );
  await cashier.open(FLOAT);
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
  const paid = await waiter.pay(order.id, {
    checkId: order.checks[0]?.id ?? '',
    method: 'card',
    amount: CARD,
    tip: TIP,
    tendered: CARD,
  });
  const payId = paid.payments?.at(-1)?.id ?? '';
  await cashier.receiveHandIn(ANA.id);
  await cashier.close({ counted: [{ denomination: centavos(FLOAT), count: 1 }], note: 'sobra' });
  clock = Date.parse('2026-12-13T17:00:00Z');
  await cashier.open(FLOAT);
  const keys: PinKeys = { proofKey: crypto.getRandomValues(new Uint8Array(32)) };
  await waiter.reversePayment(order.id, payId, {
    reasonCode: 'charged_wrong',
    note: null,
    authorizer: { staffId: MANAGER, keys },
  });
  return { db, payId, folio: paid.folio };
}

async function cardTipPaidThenReversed() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  const base = snapshotOf({ staff: [ANA, BETO], open_orders: [] });
  await applySnapshot(db, { ...base, location: { ...base.location, waiters_collect: true } });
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
    { menuItemId: PASTOR.id, qty: 2 },
  );
  // part of the bill by card with a tip: the table stays open
  const paid = await waiter.pay(order.id, {
    checkId: order.checks[0]?.id ?? '',
    method: 'card',
    amount: CARD,
    tip: TIP,
    tendered: CARD,
  });
  const payId = paid.payments?.at(-1)?.id ?? '';
  const payout = await cashier.receiveHandIn(ANA.id);
  const keys: PinKeys = { proofKey: crypto.getRandomValues(new Uint8Array(32)) };
  await waiter.reversePayment(order.id, payId, {
    reasonCode: 'charged_wrong',
    note: null,
    authorizer: { staffId: MANAGER, keys },
  });
  return { db, shift, payId, payout, folio: paid.folio };
}

describe('a card tip paid to the waiter and then reversed (#1592)', () => {
  it('Caja lists it for the manager, and nothing is owed to her again', async () => {
    const { db, payId, folio } = await cardTipPaidThenReversed();
    const desk = await readCashDesk(db, DEVICE, NOW);
    expect(desk?.tipsReversed).toEqual([
      { paymentId: payId, staffId: ANA.id, name: 'Ana', folio, tip: TIP },
    ]);
    expect(desk?.tipsOwed).toEqual([]);
    expect(desk?.tipsOwedHere).toBe(0);
    expect(desk?.expected).toBe(FLOAT - TIP);
  });

  it('her Mi turno says it in words; the corte prints it as paid and reversed', async () => {
    const { db, shift, payout, folio } = await cardTipPaidThenReversed();
    expect(await readMyShift(db, ANA.id, NOW)).toMatchObject({
      cardTipsOwed: 0,
      cardTipsPaid: 0,
      paidReversedTips: TIP,
      paidReversedFolios: [folio],
    });
    const corte = await readShiftReport(db, shift.id);
    expect(corte?.report).toMatchObject({
      tips_paid_to_waiters: TIP,
      tips_owed_to_waiters: 0,
      tips_paid_reversed: TIP,
      tips_paid_reversed_items: [{ staff_id: ANA.id, payout_id: payout.id, tip: TIP }],
    });
    if (corte === null) throw new Error('no corte');
    const printed = shiftReportLines(corte.report, corte.context, '2026-12-13T18:30:00Z');
    expect(printed.join('\n')).toMatch(/Pagadas y revertidas\s+\$3\.00/);
  });

  it('a refund today of a tip paid yesterday, by a drawer now closed, is on Caja and Mi turno', async () => {
    const { db, payId, folio } = await paidYesterdayReversedToday();
    const desk = await readCashDesk(db, DEVICE, NOW);
    expect(desk?.tipsReversed).toEqual([
      { paymentId: payId, staffId: ANA.id, name: 'Ana', folio, tip: TIP },
    ]);
    expect(await readMyShift(db, ANA.id, NOW)).toMatchObject({
      paidReversedTips: TIP,
      paidReversedFolios: [folio],
    });
  });
});
