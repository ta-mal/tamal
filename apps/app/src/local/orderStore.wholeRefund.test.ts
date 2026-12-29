import { centavos, type Permission, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { dishRefundAuthorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { billNow, refundableLines, standingRefunds } from './dishRefund';
import { awaitingPickup } from './handedOut';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';
import { wholeBillRefund } from './wholeBill';

/**
 * #1851 (proposed, recommended default "devolver-toda", waiter loop r57): "Devolver toda la
 * cuenta" as a command of the tablet: one reason and one manager's PIN write one `dish_refunded`
 * per payment with money left, all with one `whole_bill_id`, the same dishes and the same `at`,
 * each with its own proof made from that one PIN; the bill stays closed and nothing is left.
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

/** Two aguas ($60.00) and two tacos ($50.00): card $75.00 + $7.50 tip first, then cash $35.00. */
/** What the sheet shows for `closedSplit`'s bill: the card's $75.00 + $7.50, the cash's $35.00. */
const shown = (payOf: (method: string) => string) => [
  { paymentId: payOf('card'), amount: 7500, tip: 750 },
  { paymentId: payOf('cash'), amount: 3500, tip: 0 },
];

async function closedSplit() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_shifts: [SHIFT], staff: [ANA] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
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

describe('Devolver toda la cuenta on the tablet (#1851)', () => {
  it('writes one part per payment from one PIN, each proven for its own money and the whole bill', async () => {
    const { db, commands, closed, agua, taco, payOf } = await closedSplit();
    const plan = wholeBillRefund(closed);
    expect(plan?.parts.map((p) => [p.paymentId, p.amount, p.tip])).toEqual([
      [payOf('card'), 7500, 750],
      [payOf('cash'), 3500, 0],
    ]);
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);

    const after = await commands.refundWholeBill(closed.id, {
      reasonCode: 'calidad',
      expectedParts: shown(payOf),
      authorizer: { staffId: MANAGER, keys },
    });

    expect(after.status).toBe('closed');
    expect(after.payments).toEqual(closed.payments);
    const parts = (after.events ?? []).filter((e) => e.kind === 'dish_refunded');
    expect(parts).toHaveLength(2);
    const whole = parts[0]?.data?.whole_bill_id;
    if (typeof whole !== 'string') throw new Error('no whole_bill_id');
    for (const part of parts) {
      expect(part).toMatchObject({
        by: ANA.id,
        authorized_by: MANAGER,
        reason_code: 'calidad',
        at: parts[0]?.at,
        data: {
          shift_id: SHIFT.id,
          items: [
            { line_id: agua, qty: '2' },
            { line_id: taco, qty: '2' },
          ],
          cycle: 0,
          whole_bill_id: whole,
        },
      });
      const data = part.data as { payment_id: string; amount: number; tip: number };
      const message = dishRefundAuthorizationMessage(
        MANAGER,
        WHO.deviceId,
        part.id,
        Date.parse(part.at),
        {
          orderId: closed.id,
          cycle: 0,
          paymentId: data.payment_id,
          shiftId: SHIFT.id,
          items: [
            { line_id: agua, qty: '2' },
            { line_id: taco, qty: '2' },
          ],
          amount: data.amount,
          tip: data.tip,
          reasonCode: 'calidad',
          wholeBillId: whole,
        },
      );
      expect(message.split('\n').at(-1)).toBe(whole);
      expect(part.authorization_proof).toBe(await hmac(secret, message));
    }
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    expect(standingRefunds(after).map((r) => [r.data.amount, r.data.tip, r.over])).toEqual(
      expect.arrayContaining([
        [7500, 750, false],
        [3500, 0, false],
      ]),
    );
    // "Total actual $0.00": nothing left to give back, not a dish, not the whole bill again
    expect(billNow(after)).toMatchObject({ refunded: 11000, now: 0, review: false });
    expect(refundableLines(after)).toEqual([]);
    expect(wholeBillRefund(after)).toBeNull();
    expect(
      (await readOrder(db, closed.id))?.events?.filter((e) => e.kind === 'dish_refunded'),
    ).toHaveLength(2);
  });

  it('leaves out a dish already given back', async () => {
    const { commands, closed, agua, taco, payOf } = await closedSplit();
    const one = await commands.refundDish(closed.id, {
      reasonCode: 'no_llego',
      note: null,
      paymentId: payOf('cash'),
      items: [{ lineId: agua, qty: '1' }],
      withTip: false,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    const plan = wholeBillRefund(one);
    expect(plan?.items).toEqual([
      { lineId: agua, qty: '1' },
      { lineId: taco, qty: '2' },
    ]);
    expect(plan?.parts.map((p) => [p.amount, p.tip])).toEqual([
      [7500, 750],
      [500, 0],
    ]);
    const after = await commands.refundWholeBill(closed.id, {
      reasonCode: 'calidad',
      expectedParts: plan?.parts ?? [],
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    expect(standingRefunds(after).every((r) => !r.over)).toBe(true);
    expect(billNow(after)?.now).toBe(0);
  });

  it('refuses before any proof when the bill changed since the sheet showed its amount, and forgets the key', async () => {
    const { commands, closed, agua, payOf } = await closedSplit();
    // another tablet's refund of an agua arrived after the sheet said $117.50
    await commands.refundDish(closed.id, {
      reasonCode: 'no_llego',
      note: null,
      paymentId: payOf('card'),
      items: [{ lineId: agua, qty: '1' }],
      withTip: false,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    const keys = proofKey();
    await expect(
      commands.refundWholeBill(closed.id, {
        reasonCode: 'calidad',
        expectedParts: shown(payOf),
        authorizer: { staffId: MANAGER, keys },
      }),
    ).rejects.toMatchObject({ code: 'refund_changed' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  // Review: the done screen says each terminal's amount; a split that moved between payments
  // with the same total would have it tell the manager the wrong amount per terminal.
  it('refuses when the sheet showed another split, even for the same total', async () => {
    const { commands, closed, payOf } = await closedSplit();
    const keys = proofKey();
    await expect(
      commands.refundWholeBill(closed.id, {
        reasonCode: 'calidad',
        expectedParts: [
          { paymentId: payOf('card'), amount: 7000, tip: 750 },
          { paymentId: payOf('cash'), amount: 4000, tip: 0 },
        ],
        authorizer: { staffId: MANAGER, keys },
      }),
    ).rejects.toMatchObject({ code: 'refund_changed' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('refuses a bill with nothing left to give back', async () => {
    const { commands, closed, payOf } = await closedSplit();
    await commands.refundWholeBill(closed.id, {
      reasonCode: 'otro',
      expectedParts: shown(payOf),
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    await expect(
      commands.refundWholeBill(closed.id, {
        reasonCode: 'otro',
        expectedParts: [],
        authorizer: { staffId: MANAGER, keys: proofKey() },
      }),
    ).rejects.toMatchObject({ code: 'nothing_to_refund' });
  });

  it('a take-out given back in full no longer waits in "Para llevar" (#1817)', async () => {
    const { commands, closed, payOf } = await closedSplit();
    expect(awaitingPickup({ ...closed, channel: 'takeout' })).toBe(true);
    const after = await commands.refundWholeBill(closed.id, {
      reasonCode: 'otro',
      expectedParts: shown(payOf),
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    expect(billNow(after)?.now).toBe(0);
    expect(awaitingPickup({ ...after, channel: 'takeout' })).toBe(false);
  });
});
