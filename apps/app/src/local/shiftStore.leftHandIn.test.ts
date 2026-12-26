import { centavos, type PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { cashMovementAuthorizationMessage, type PinKeys } from '../pin/pinCrypto';
import { applySnapshot } from './apply';
import { ANA, id, PASTOR, snapshotOf } from './fixtures.testing';
import { readMyShift } from './myShift';
import { createOrderCommands } from './orderStore';
import { readShiftReport } from './shiftReport';
import { createShiftCommands, readCashDesk } from './shiftStore';

/**
 * #1487 (proposed, recommended default "siguiente-turno"): the cash a manager's close left with a
 * waiter (`hand_ins_left`) shows on the next open shift as "De un corte cerrado"; its "Recibir"
 * needs a person who may reopen (`pos.reopen`: the manager at the register, or a manager's PIN
 * on the spot). The cash lands in the open drawer; the closed corte counts it as received after
 * the close; her Mi turno stops showing it, after a snapshot too.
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
const keysOf = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

/** Ana took 35.00 at her table; the manager closed leaving it; Beto opened the next shift. */
async function leftWithAna() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, BETO, GERENTE], open_orders: [] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const tick = () => (clock += 1000);
  const as = (who: PosStaff) =>
    createShiftCommands(() => Promise.resolve(db), { staffId: who.id, deviceId: DEVICE }, tick);
  await as(BETO).open(50000);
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
  const closed = await as(GERENTE).close({ counted: COUNT, note: null });
  await as(BETO).open(20000);
  return { db, as, closed };
}

describe('cash a closed shift left with a waiter (#1487)', () => {
  it('shows on the next open shift as from a closed corte, never in its own hand-ins', async () => {
    const { db, closed } = await leftWithAna();
    const desk = await readCashDesk(db, DEVICE);
    expect(desk?.handIns).toEqual([]);
    expect(desk?.leftHandIns).toEqual([
      // #1576: the 30.00 sale; her 5.00 cash tip is hers
      { staffId: ANA.id, name: ANA.display_name, pending: 3000, shiftIds: [closed.id] },
    ]);
    expect(desk?.expected).toBe(20000);
  });

  it('a cashier who may not reopen needs a manager', async () => {
    const { db, as } = await leftWithAna();
    await expect(as(BETO).receiveLeftHandIn(ANA.id)).rejects.toMatchObject({
      code: 'permission_missing',
    });
    // a PIN of someone who may not reopen does not allow it either
    await expect(
      as(BETO).receiveLeftHandIn(ANA.id, { staffId: BETO.id, keys: keysOf() }),
    ).rejects.toMatchObject({ code: 'approver_not_allowed' });
    expect((await readCashDesk(db, DEVICE))?.leftHandIns).toHaveLength(1);
  });

  it('with a manager’s PIN it lands in the open drawer, signed for the waiter and the closed shift', async () => {
    const { db, as, closed } = await leftWithAna();
    const keys = keysOf();
    const key = keys.proofKey.slice();
    const [got, ...more] = await as(BETO).receiveLeftHandIn(ANA.id, {
      staffId: GERENTE.id,
      keys,
    });
    expect(more).toEqual([]);
    expect(got).toMatchObject({
      kind: 'cash_in',
      amount: 3000,
      reason_code: 'waiter_hand_in',
      from_staff_id: ANA.id,
      from_shift_id: closed.id,
      created_by: BETO.id,
      authorized_by: GERENTE.id,
    });
    expect(got?.covers_payment_ids).toBeUndefined();
    if (got === undefined) throw new Error('no receipt');
    const message = cashMovementAuthorizationMessage(
      GERENTE.id,
      DEVICE,
      got.id,
      Date.parse(got.created_at),
      {
        kind: 'cash_in',
        amount: 3000,
        shiftId: got.shift_id,
        createdBy: BETO.id,
        reasonCode: 'waiter_hand_in',
        correctsId: null,
        expenseCategoryId: null,
        note: null,
        fromStaffId: ANA.id,
        fromShiftId: closed.id,
      },
    );
    expect(got.authorization_proof).toBe(await hmac(key, message));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    const desk = await readCashDesk(db, DEVICE);
    expect(desk?.leftHandIns).toEqual([]);
    expect(desk?.expected).toBe(23000);
    // the closed corte: received after the close, nothing still to hand over
    const corte = await readShiftReport(db, closed.id);
    expect(corte?.report.hand_ins).toMatchObject([
      { staff_id: ANA.id, pending: 0, received_after_close: 3000 },
    ]);
    expect(corte?.report.expected_cash).toBe(closed.close?.expected_cash);
    expect((await readMyShift(db, ANA.id)).toHandInClosed).toBe(0);
    // a second tap has nothing left to receive
    await expect(as(GERENTE).receiveLeftHandIn(ANA.id)).rejects.toMatchObject({
      code: 'nothing_to_receive',
    });
  });

  it('a manager at the register receives it with no other PIN', async () => {
    const { as, closed } = await leftWithAna();
    const [got] = await as(GERENTE).receiveLeftHandIn(ANA.id);
    expect(got).toMatchObject({ from_shift_id: closed.id, created_by: GERENTE.id });
    expect(got?.authorized_by).toBeUndefined();
  });

  it('a snapshot keeps the closed shift that left it, and what received it', async () => {
    const { db, as, closed } = await leftWithAna();
    const desk = await readCashDesk(db, DEVICE);
    if (desk === null) throw new Error('no open shift');
    const open = desk.shift;
    const fresh = () =>
      snapshotOf({
        staff: [ANA, BETO, GERENTE],
        open_orders: [],
        open_shifts: [open],
        left_shifts: [closed],
      });
    // the server confirmed every push: nothing waits
    await db.batch([{ sql: `DELETE FROM shift_pending` }, { sql: `DELETE FROM cash_pending` }]);
    await applySnapshot(db, fresh());
    expect((await readMyShift(db, ANA.id)).toHandInClosed).toBe(3000);
    const [got] = await as(GERENTE).receiveLeftHandIn(ANA.id);
    await db.batch([{ sql: `DELETE FROM cash_pending` }]);
    await applySnapshot(db, { ...fresh(), cash_movements: got === undefined ? [] : [got] });
    expect((await readMyShift(db, ANA.id)).toHandInClosed).toBe(0);
    expect((await readCashDesk(db, DEVICE))?.leftHandIns).toEqual([]);
  });
});
