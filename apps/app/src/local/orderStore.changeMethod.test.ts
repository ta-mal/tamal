import { type CashMovement, centavos, type Permission, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { authorizationMessage, type PinKeys, tipAuthorizationMessage } from '../pin/pinCrypto';
import { applyPull, applySnapshot } from './apply';
import {
  CHANGE_METHOD_REASON,
  cannotChange,
  changedPayments,
  changePaymentMethod,
} from './changeMethod';
import {
  ANA,
  id,
  LOCATION_ID,
  PASTOR,
  pullOf,
  snapshotOf,
  T0,
  VOID_MANAGER,
} from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

/**
 * #1829 (proposed, "cambiar-forma-de-pago"): on a closed bill, one manager's PIN changes how a
 * payment was paid. Two facts at one instant (the reversal, reason `change_method`, and a new
 * payment of the same amount and tip naming it); the bill is never reopened.
 */
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const CASHIER_NO_VOID = { ...VOID_MANAGER, id: id(302), permissions: ['pos.pay'] as Permission[] };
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

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

/**
 * A bill of two tacos ($50.00) paid in cash with `tip` (by a person who may allow any tip),
 * closed; `commands` are those of a person holding `permissions` on the same tablet.
 */
async function closedCash(
  tip = 500,
  permissions: Permission[] = WHO.permissions,
  method: 'cash' | 'card' = 'cash',
  change = 0,
) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ open_shifts: [SHIFT], staff: [ANA, VOID_MANAGER, CASHIER_NO_VOID] }),
  );
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const as = (held: Permission[]) =>
    createOrderCommands(
      () => Promise.resolve(db),
      { ...WHO, permissions: held },
      () => {
        clock += 1000;
        return clock;
      },
    );
  const payer = as([...WHO.permissions, 'pos.discount']);
  const commands = as(permissions);
  const open = await payer.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  const order = await payer.pay(open.id, {
    checkId: open.checks[0]?.id ?? '',
    method,
    amount: 5000,
    tip,
    ...(method === 'cash' ? { tendered: 5000 + tip + change } : {}),
  });
  return { db, commands, order, paymentId: order.payments?.[0]?.id ?? '' };
}

const keysOf = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

describe('Cambiar forma de pago on a closed bill (#1829)', () => {
  it('cash to card: still closed, reversal and new payment at one instant, one proof', async () => {
    const { db, commands, order, paymentId } = await closedCash();
    expect(order.status).toBe('closed');
    const keys = keysOf();
    const secret = Uint8Array.from(keys.proofKey);

    const after = await commands.changePaymentMethod(order.id, paymentId, {
      method: 'card',
      authorizer: { staffId: VOID_MANAGER.id, keys },
    });

    expect(after.status).toBe('closed');
    expect(after.reopen_count ?? 0).toBe(0);
    expect(after.totals.due).toBe(0);
    const [old, next] = after.payments ?? [];
    expect(old?.reversal).toMatchObject({
      by: ANA.id,
      authorized_by: VOID_MANAGER.id,
      reason_code: CHANGE_METHOD_REASON,
      device_id: WHO.deviceId,
    });
    expect(next).toMatchObject({
      method: 'card',
      amount: 5000,
      tip: 500,
      tendered: null,
      change: null,
      shift_id: SHIFT.id,
      created_by: ANA.id,
      replaces_payment_id: paymentId,
      reversal: null,
    });
    // dated when the guest paid (the old payment's instant); the reversal says when it changed
    expect(next?.created_at).toBe(old?.created_at);
    expect(Date.parse(old?.reversal?.at ?? '')).toBeGreaterThan(Date.parse(old?.created_at ?? ''));
    const at = Date.parse(old?.reversal?.at ?? '');
    const message = authorizationMessage(VOID_MANAGER.id, WHO.deviceId, 'reversal', paymentId, at);
    expect(old?.reversal?.authorization_proof).toBe(await hmac(secret, message));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    expect([...changedPayments(after).keys()]).toEqual([paymentId]);
    expect((await readOrder(db, order.id))?.payments).toHaveLength(2);
  });

  it('card back to cash carries the money as handed over, no change', async () => {
    const { commands, order, paymentId } = await closedCash();
    const card = await commands.changePaymentMethod(order.id, paymentId, {
      method: 'card',
      authorizer: { staffId: VOID_MANAGER.id, keys: keysOf() },
    });
    const cardId = card.payments?.[1]?.id ?? '';
    const cash = await commands.changePaymentMethod(order.id, cardId, {
      method: 'cash',
      authorizer: { staffId: VOID_MANAGER.id, keys: keysOf() },
    });
    expect(cash.payments?.[2]).toMatchObject({ method: 'cash', tendered: 5500, change: 0 });
    expect(changedPayments(cash).size).toBe(2);
  });

  it('a big carried tip is allowed by the same PIN, for the new payment', async () => {
    // $50.00 with a $20.00 tip: 40 %, over the 30 % a cashier may take alone
    const { commands, order, paymentId } = await closedCash(2000, ['pos.sell', 'pos.pay']);
    const keys = keysOf();
    const secret = Uint8Array.from(keys.proofKey);
    const after = await commands.changePaymentMethod(order.id, paymentId, {
      method: 'card',
      authorizer: { staffId: VOID_MANAGER.id, keys },
    });
    const next = after.payments?.[1];
    const at = Date.parse(next?.created_at ?? '');
    const message = tipAuthorizationMessage(
      VOID_MANAGER.id,
      WHO.deviceId,
      next?.id ?? '',
      at,
      2000,
    );
    expect(next?.tip_approval).toEqual({
      authorized_by: VOID_MANAGER.id,
      authorization_proof: await hmac(secret, message),
    });
  });

  it('refuses what the sheet never offers, and forgets the key every time', async () => {
    const { commands, order, paymentId } = await closedCash();
    const ask = (method: 'card' | 'cash' | 'transfer', staffId = VOID_MANAGER.id) => {
      const keys = keysOf();
      return {
        keys,
        input: { method, authorizer: { staffId, keys } },
      };
    };
    const same = ask('cash');
    await expect(
      commands.changePaymentMethod(order.id, paymentId, same.input),
    ).rejects.toMatchObject({ code: 'same_method' });
    expect(same.keys.proofKey.every((b) => b === 0)).toBe(true);
    // a transfer needs its tracking key
    await expect(
      commands.changePaymentMethod(order.id, paymentId, ask('transfer').input),
    ).rejects.toMatchObject({ code: 'transfer_reference_invalid' });
    // the PIN of someone who may not void allows nothing
    await expect(
      commands.changePaymentMethod(order.id, paymentId, ask('card', CASHIER_NO_VOID.id).input),
    ).rejects.toMatchObject({ code: 'approver_not_allowed' });
    // a reversed payment cannot change again
    await commands.changePaymentMethod(order.id, paymentId, ask('card').input);
    await expect(
      commands.changePaymentMethod(order.id, paymentId, ask('transfer').input),
    ).rejects.toMatchObject({ code: 'already_reversed' });
  });

  it('only in the drawer that took the payment, while its shift is open', async () => {
    const { db, commands, order, paymentId } = await closedCash();
    // the register opened a new shift since: the old drawer would end over, this one short
    await applyPull(
      db,
      pullOf('2', {
        shifts: [{ ...SHIFT, id: id(701), opened_at: '2026-12-13T19:00:00Z' }],
      }),
    );
    const keys = keysOf();
    await expect(
      commands.changePaymentMethod(order.id, paymentId, {
        method: 'card',
        authorizer: { staffId: VOID_MANAGER.id, keys },
      }),
    ).rejects.toMatchObject({ code: 'other_drawer' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('not when a payout already paid its tip to the waiter', async () => {
    const { db, commands, order, paymentId } = await closedCash(500, WHO.permissions, 'card');
    const payout = {
      id: id(9801),
      shift_id: SHIFT.id,
      kind: 'tip_payout',
      amount: 500,
      reason_code: 'waiter_card_tips',
      from_staff_id: ANA.id,
      covers_payment_ids: [paymentId],
      created_at: '2026-12-13T18:30:00Z',
      created_by: id(300),
      device_id: WHO.deviceId,
    } as unknown as CashMovement;
    await applyPull(db, pullOf('2', { cash_movements: [payout] }));
    const keys = keysOf();
    await expect(
      commands.changePaymentMethod(order.id, paymentId, {
        method: 'cash',
        authorizer: { staffId: VOID_MANAGER.id, keys },
      }),
    ).rejects.toMatchObject({ code: 'tip_paid_out' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('not when a "Corregir cambio" says the guest got other change than was due (#1810)', async () => {
    // $55.00 with the tip, paid with $100.00: $45.00 of change due, the cashier gave $25.00
    const { commands, order, paymentId } = await closedCash(
      500,
      [...WHO.permissions, 'pos.cash_movement'],
      'cash',
      4500,
    );
    const short = await commands.fixChange(order.id, { paymentId, changeGiven: 2500 });
    const payment = short.payments?.[0];
    if (payment === undefined) throw new Error('no payment');
    expect(cannotChange(short, payment)).toBe('change_fixed');
    const keys = keysOf();
    await expect(
      commands.changePaymentMethod(order.id, paymentId, {
        method: 'card',
        authorizer: { staffId: VOID_MANAGER.id, keys },
      }),
    ).rejects.toMatchObject({ code: 'change_fixed' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    // a later correction saying the change was right leaves it offered again
    const right = await commands.fixChange(order.id, { paymentId, changeGiven: 4500 });
    expect(cannotChange(right, payment)).toBeNull();
  });

  it('new cash is a waiter’s at the table only when she held the table when the guest paid', async () => {
    const { order, paymentId } = await closedCash(500, WHO.permissions, 'card');
    const input = {
      method: 'cash' as const,
      authorizedBy: VOID_MANAGER.id,
      authorizationProof: 'proof',
      atTable: true,
      mayAllowBigTip: true,
    };
    const now = Date.parse('2026-12-13T18:30:00Z');
    const newCash = (by: string) =>
      changePaymentMethod(order, paymentId, input, { by, deviceId: WHO.deviceId, now }, SHIFT.id)
        .payments?.[1];
    // Ana held her table: the cash is in her hand to hand over
    expect(newCash(ANA.id)?.at_table).toBe(true);
    // another waiter changing it: rung into the drawer, so Ana's tip is still owed to her
    expect(newCash(id(555))?.at_table ?? false).toBe(false);
  });

  it('is for people who may take payments', async () => {
    const { commands: waiter, order, paymentId } = await closedCash(500, ['pos.sell']);
    const keys = keysOf();
    await expect(
      waiter.changePaymentMethod(order.id, paymentId, {
        method: 'card',
        authorizer: { staffId: VOID_MANAGER.id, keys },
      }),
    ).rejects.toMatchObject({ code: 'pay_permission_missing' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });
});
