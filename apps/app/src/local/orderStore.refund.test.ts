import { centavos, type Permission, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { dishRefundAuthorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';
import { refundableLines, standingRefunds } from './dishRefund';

/**
 * #1679 (proposed, "devolver-platillo"): "Devolver un platillo" on a closed bill, as a command of
 * the tablet: validated first, one `dish_refunded` event with the amount of the rule, the
 * manager's proof made for exactly that event, the bill left closed.
 */
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const MANAGER = id(301);
const SHIFT: Shift = {
  id: id(700),
  location_id: LOCATION_ID,
  device_id: id(900),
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

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

/** A closed split bill: two aguas ($60.00) and two tacos ($50.00); card $75.00 + $7.50 tip, cash $35.00. */
async function closedSplit(options: { shifts?: Shift[]; permissions?: Permission[] } = {}) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_shifts: options.shifts ?? [SHIFT], staff: [ANA] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    { ...WHO, permissions: options.permissions ?? WHO.permissions },
    () => (clock += 1000),
    () => driver,
  );
  const first = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: AGUA.id, qty: 2 },
  );
  const order = await commands.addDish(
    { orderId: first.id, tableId: null },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  const checkId = order.checks[0]?.id ?? '';
  await commands.pay(order.id, {
    checkId,
    method: 'card',
    amount: 7500,
    tip: 750,
    reference: '4242',
  });
  const closed = await commands.pay(order.id, {
    checkId,
    method: 'cash',
    amount: 3500,
    tip: 0,
    tendered: 3500,
  });
  const lineOf = (name: string) => closed.lines?.find((l) => l.name === name)?.id ?? '';
  const payOf = (method: string) => closed.payments?.find((p) => p.method === method)?.id ?? '';
  return { db, commands, closed, agua: lineOf(AGUA.name), taco: lineOf(PASTOR.name), payOf };
}

const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });
const why = { reasonCode: 'no_llego', note: null };

describe('giving back a dish of a closed bill (#1679)', () => {
  it('saves one dish_refunded with the rule’s amount and a proof made for this event, the bill staying closed', async () => {
    const { db, commands, closed, agua, payOf } = await closedSplit();
    expect(closed.status).toBe('closed');
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);

    const after = await commands.refundDish(closed.id, {
      ...why,
      paymentId: payOf('card'),
      items: [{ lineId: agua, qty: '1' }],
      withTip: false,
      authorizer: { staffId: MANAGER, keys },
    });

    expect(after.status).toBe('closed');
    expect(after.payments).toEqual(closed.payments);
    const event = after.events?.find((e) => e.kind === 'dish_refunded');
    expect(event).toMatchObject({
      by: ANA.id,
      authorized_by: MANAGER,
      reason_code: 'no_llego',
      device_id: WHO.deviceId,
      data: {
        payment_id: payOf('card'),
        shift_id: SHIFT.id,
        items: [{ line_id: agua, qty: '1' }],
        amount: 3000,
        tip: 0,
        cycle: 0,
      },
    });
    // #1689: the proof signs this refund's money, dishes, drawer and reason (message v4)
    const message = dishRefundAuthorizationMessage(
      MANAGER,
      WHO.deviceId,
      event?.id ?? '',
      Date.parse(event?.at ?? ''),
      {
        orderId: closed.id,
        cycle: 0,
        paymentId: payOf('card'),
        shiftId: SHIFT.id,
        items: [{ line_id: agua, qty: '1' }],
        amount: 3000,
        tip: 0,
        reasonCode: 'no_llego',
      },
    );
    expect(message.split('\n').slice(10)).toEqual(['3000', '0', `${agua}:1`, 'no_llego']);
    expect(event?.authorization_proof).toBe(await hmac(secret, message));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    // on the disk, waiting to be pushed, and the rule reads it as standing
    expect((await readOrder(db, closed.id))?.events?.some((e) => e.kind === 'dish_refunded')).toBe(
      true,
    );
    const [pending] = await db.query(`SELECT rev FROM order_pending WHERE order_id = ?`, [
      closed.id,
    ]);
    expect(Number(pending?.rev)).toBeGreaterThan(1);
    expect(standingRefunds(after).map((r) => [r.computed, r.over])).toEqual([[3000, false]]);
    expect(refundableLines(after).find((l) => l.lineId === agua)?.unitsLeft).toBe(1);
  });

  it('gives the payment’s whole tip back too, once', async () => {
    const { commands, closed, agua, payOf } = await closedSplit();
    const card = payOf('card');
    const first = await commands.refundDish(closed.id, {
      ...why,
      paymentId: card,
      items: [{ lineId: agua, qty: '1' }],
      withTip: true,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    expect(first.events?.find((e) => e.kind === 'dish_refunded')?.data).toMatchObject({
      amount: 3000,
      tip: 750,
    });
    const second = await commands.refundDish(closed.id, {
      ...why,
      paymentId: card,
      items: [{ lineId: agua, qty: '1' }],
      withTip: true,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    const refunds = standingRefunds(second);
    expect(refunds.map((r) => [r.data.amount, r.data.tip, r.over])).toEqual([
      [3000, 750, false],
      [3000, 0, false],
    ]);
  });

  it('refuses before any proof, and forgets the key: a dish with none left, more than the payment holds, a payment that is not there', async () => {
    const { db, commands, closed, agua, taco, payOf } = await closedSplit();
    const cash = payOf('cash');
    await commands.refundDish(closed.id, {
      ...why,
      paymentId: cash,
      items: [{ lineId: agua, qty: '1' }],
      withTip: false,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    const tries: [string, { paymentId: string; items: { lineId: string; qty: string }[] }][] = [
      // $30.00 + $50.00 of tacos is more than the $5.00 left of the $35.00 cash payment
      ['refund_over_payment', { paymentId: cash, items: [{ lineId: taco, qty: '2' }] }],
      // a part of a unit
      ['dish_not_refundable', { paymentId: cash, items: [{ lineId: agua, qty: '1.5' }] }],
      // more units than the line has left
      ['dish_not_refundable', { paymentId: cash, items: [{ lineId: agua, qty: '2' }] }],
      ['not_found', { paymentId: id(999), items: [{ lineId: agua, qty: '1' }] }],
    ];
    const revBefore = await db.query(`SELECT rev FROM order_pending`);
    for (const [code, ask] of tries) {
      const keys = proofKey();
      await expect(
        commands.refundDish(closed.id, {
          ...why,
          ...ask,
          withTip: false,
          authorizer: { staffId: MANAGER, keys },
        }),
      ).rejects.toMatchObject({ code });
      expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    }
    expect(await db.query(`SELECT rev FROM order_pending`)).toEqual(revBefore);
  });

  it('needs a reason, a manager, a closed bill, an open shift and the right to take payments', async () => {
    const { commands, closed, agua, payOf } = await closedSplit();
    const ask = { paymentId: payOf('card'), items: [{ lineId: agua, qty: '1' }], withTip: false };
    const noReason = proofKey();
    await expect(
      commands.refundDish(closed.id, {
        ...ask,
        reasonCode: '',
        authorizer: { staffId: MANAGER, keys: noReason },
      }),
    ).rejects.toMatchObject({ code: 'reason_needed' });
    expect(noReason.proofKey.every((b) => b === 0)).toBe(true);
    const nobody = proofKey();
    await expect(
      commands.refundDish(closed.id, { ...why, ...ask, authorizer: { staffId: '', keys: nobody } }),
    ).rejects.toMatchObject({ code: 'authorization_needed' });
    expect(nobody.proofKey.every((b) => b === 0)).toBe(true);

    // an open bill
    const open = await commands.reopenOrder(closed.id, {
      reasonCode: 'other',
      note: null,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    const keys = proofKey();
    await expect(
      commands.refundDish(open.id, { ...why, ...ask, authorizer: { staffId: MANAGER, keys } }),
    ).rejects.toMatchObject({ code: 'order_not_closed' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('refuses with no open shift (the drawer that pays) and for a person who may not take payments', async () => {
    const memoryNoShift = await closedSplit({ shifts: [SHIFT] });
    // close the world's shift on the disk: no open shift is left for the register
    await memoryNoShift.db.query(`UPDATE pos_shift SET status = 'closed'`);
    const keys = proofKey();
    await expect(
      memoryNoShift.commands.refundDish(memoryNoShift.closed.id, {
        ...why,
        paymentId: memoryNoShift.payOf('card'),
        items: [{ lineId: memoryNoShift.agua, qty: '1' }],
        withTip: false,
        authorizer: { staffId: MANAGER, keys },
      }),
    ).rejects.toMatchObject({ code: 'no_open_shift_refund' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);

    const waiter = await closedSplit();
    const noPay = createOrderCommands(
      () => Promise.resolve(waiter.db),
      { ...WHO, permissions: ['pos.sell'] as Permission[] },
      () => Date.parse('2026-12-13T19:00:00Z'),
      () => driver,
    );
    const key = proofKey();
    await expect(
      noPay.refundDish(waiter.closed.id, {
        ...why,
        paymentId: waiter.payOf('card'),
        items: [{ lineId: waiter.agua, qty: '1' }],
        withTip: false,
        authorizer: { staffId: MANAGER, keys: key },
      }),
    ).rejects.toMatchObject({ code: 'pay_permission_missing' });
    expect(key.proofKey.every((b) => b === 0)).toBe(true);
  });
});
