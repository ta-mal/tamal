import { centavos, type PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { readMyShift } from './myShift';
import { createOrderCommands } from './orderStore';
import { createShiftCommands, readCashDesk } from './shiftStore';

/**
 * #1576 (proposed, recommended default "propina-tuya"): where waiters collect at the table, a
 * waiter keeps her cash tips and hands in only the cash for her sales; the cashier's one "Recibir"
 * also pays her card tips from the drawer (a `tip_payout` naming the card payments), so the
 * drawer expects that much less, and her Mi turno says they were paid.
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

/** Ana's evening: a 30.00 cash sale with a 5.00 tip in her hand, a 30.00 card sale tipped 7.00. */
async function anasEvening(collect = true, card = true) {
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
  const sale = async (method: 'cash' | 'card', tip: number) => {
    const order = await waiter.addDish(
      { orderId: null, tableId: id(401) },
      { menuItemId: PASTOR.id, qty: 2 },
    );
    return waiter.pay(order.id, {
      checkId: order.checks[0]?.id ?? '',
      method,
      amount: 3000,
      tip,
      ...(method === 'cash' ? { tendered: 3000 + tip } : {}),
    });
  };
  await sale('cash', 500);
  const carded = card ? await sale('card', 700) : null;
  const cardId = carded?.payments?.at(-1)?.id ?? '';
  return { db, cashier, cardId };
}

describe('Recibir pays a waiter her card tips from the drawer (#1576)', () => {
  it('before the tap: Caja says her hand-in and the card tips it will pay', async () => {
    const { db } = await anasEvening();
    const desk = await readCashDesk(db, DEVICE, NOW);
    expect(desk?.handIns).toMatchObject([{ staffId: ANA.id, pending: 3000 }]);
    expect(desk?.tipsOwed).toMatchObject([{ staffId: ANA.id, name: 'Ana', amount: 700 }]);
    expect(desk?.expected).toBe(50000);
    expect(await readMyShift(db, ANA.id, NOW)).toMatchObject({
      collects: true,
      toHandIn: 3000,
      cashTipsKept: 500,
      cardTipsOwed: 700,
      cardTipsPaid: 0,
    });
  });

  it('one tap receives her sale cash and pays her card tips: the drawer expects 30.00 - 7.00 more', async () => {
    const { db, cashier, cardId } = await anasEvening();
    const receipt = await cashier.receiveHandIn(ANA.id);
    expect(receipt).toMatchObject({ kind: 'cash_in', amount: 3000, from_staff_id: ANA.id });
    const desk = await readCashDesk(db, DEVICE, NOW);
    const payout = desk?.movements.find((m) => m.kind === 'tip_payout');
    expect(payout).toMatchObject({
      kind: 'tip_payout',
      amount: 700,
      reason_code: 'waiter_card_tips',
      from_staff_id: ANA.id,
      covers_payment_ids: [cardId],
      created_by: BETO.id,
    });
    expect(payout?.from_shift_id).toBeUndefined();
    expect(desk?.handIns).toEqual([]);
    expect(desk?.tipsOwed).toEqual([]);
    expect(desk?.expected).toBe(50000 + 3000 - 700);
    expect(await readMyShift(db, ANA.id, NOW)).toMatchObject({
      toHandIn: 0,
      cashTipsKept: 500,
      cardTipsOwed: 0,
      cardTipsPaid: 700,
    });
    // nothing is left: a second tap pays no tip twice
    await expect(cashier.receiveHandIn(ANA.id)).rejects.toMatchObject({
      code: 'nothing_to_receive',
    });
  });

  it('a payout is never corrected', async () => {
    const { db, cashier } = await anasEvening();
    await cashier.receiveHandIn(ANA.id);
    const payout = (await readCashDesk(db, DEVICE, NOW))?.movements.find(
      (m) => m.kind === 'tip_payout',
    );
    await expect(
      cashier.correct(payout?.id ?? '', { rightAmount: 0, reasonCode: 'typo' }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('a cashier cannot close while a waiter is owed card tips; once paid she can (skeptic review)', async () => {
    const { db, cashier } = await anasEvening();
    const count = [{ denomination: centavos(50000), count: 1 }];
    // "Recibir" would pay her card tips with her cash: write the receipt alone (as a tablet
    // before 0.9.0 would) to leave only the tips owed
    await cashier.record({
      kind: 'cash_in',
      amount: 3000,
      reasonCode: 'waiter_hand_in',
      fromStaffId: ANA.id,
    });
    const desk = await readCashDesk(db, DEVICE, NOW);
    expect(desk?.tipsOwed).toMatchObject([{ staffId: ANA.id, amount: 700 }]);
    expect(desk?.tipsOwedHere).toBe(700);
    await expect(cashier.close({ counted: count, note: null })).rejects.toMatchObject({
      code: 'hand_ins_pending',
    });
    expect((await readCashDesk(db, DEVICE, NOW))?.shift.status).toBe('open');
    await cashier.receiveHandIn(ANA.id);
    expect((await readCashDesk(db, DEVICE, NOW))?.tipsOwed).toEqual([]);
    await expect(cashier.close({ counted: count, note: null })).resolves.toMatchObject({
      status: 'closed',
    });
  });

  it('another register’s card tips show in Caja but never hold this close (skeptic review, round 2)', async () => {
    const { db, cashier, cardId } = await anasEvening();
    await cashier.record({
      kind: 'cash_in',
      amount: 3000,
      reasonCode: 'waiter_hand_in',
      fromStaffId: ANA.id,
    });
    // her card payment was charged into another register's shift
    for (const r of await db.query(`SELECT id, doc FROM pos_order`)) {
      const doc = JSON.parse(String(r.doc)) as { payments: { id: string; shift_id: string }[] };
      const pays = doc.payments.map((p) => (p.id === cardId ? { ...p, shift_id: id(799) } : p));
      await db.batch([
        {
          sql: `UPDATE pos_order SET doc = ? WHERE id = ?`,
          params: [JSON.stringify({ ...doc, payments: pays }), String(r.id)],
        },
      ]);
    }
    const desk = await readCashDesk(db, DEVICE, NOW);
    expect(desk?.tipsOwed).toMatchObject([{ staffId: ANA.id, amount: 700 }]);
    expect(desk?.tipsOwedHere).toBe(0);
    await expect(
      cashier.close({ counted: [{ denomination: centavos(50000), count: 1 }], note: null }),
    ).resolves.toMatchObject({ status: 'closed' });
  });

  it('the next business day, her card tips charged into the shift still open are owed (skeptic review)', async () => {
    const { db } = await anasEvening();
    const tomorrow = Date.parse('2026-12-14T18:30:00Z');
    expect((await readCashDesk(db, DEVICE, tomorrow))?.tipsOwed).toMatchObject([
      { staffId: ANA.id, amount: 700 },
    ]);
  });

  it('where waiters do not collect, Recibir pays no tips', async () => {
    const { db } = await anasEvening(false);
    const desk = await readCashDesk(db, DEVICE, NOW);
    expect(desk?.tipsOwed).toEqual([]);
    expect((await readMyShift(db, ANA.id, NOW)).collects).toBe(false);
  });

  it('a waiter owed only card tips has a row; the tap pays them alone', async () => {
    const { db, cashier } = await anasEvening();
    await cashier.receiveHandIn(ANA.id);
    // a later card sale tipped 4.00, and no cash in her hand
    const waiter = createOrderCommands(
      () => Promise.resolve(db),
      {
        staffId: ANA.id,
        deviceId: id(901),
        folioPrefix: 'B',
        permissions: ['pos.sell', 'pos.pay'],
        collectsAtTable: true,
      },
      () => Date.parse('2026-12-13T18:20:00Z'),
    );
    const order = await waiter.addDish(
      { orderId: null, tableId: id(401) },
      { menuItemId: PASTOR.id, qty: 2 },
    );
    await waiter.pay(order.id, {
      checkId: order.checks[0]?.id ?? '',
      method: 'card',
      amount: 3000,
      tip: 400,
    });
    const desk = await readCashDesk(db, DEVICE, NOW);
    expect(desk?.handIns).toEqual([]);
    expect(desk?.tipsOwed).toMatchObject([{ staffId: ANA.id, amount: 400 }]);
    const first = await cashier.receiveHandIn(ANA.id);
    expect(first).toMatchObject({ kind: 'tip_payout', amount: 400 });
    expect((await readCashDesk(db, DEVICE, NOW))?.expected).toBe(50000 + 3000 - 700 - 400);
    expect(LOCATION_ID).toBe(desk?.shift.location_id);
  });
});
