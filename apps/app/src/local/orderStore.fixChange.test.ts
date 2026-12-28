import { centavos, type Permission, type PosStaff, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { changeFixAuthorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { standingFixes, drawerChangeFixed } from './changeFix';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0, VOID_MANAGER } from './fixtures.testing';
import { createOrderCommands } from './orderStore';

/**
 * #1810 (proposed, "corregir-cambio"): "Corregir cambio" as a command of the tablet. No PIN for
 * the person who took the payment, holding `pos.cash_movement`, in the drawer it went into; any
 * other needs a manager who may reopen, whose proof is made for exactly this event.
 */
const DEVICE = id(900);
const MANAGER: PosStaff = { ...VOID_MANAGER, id: id(302), permissions: ['pos.sell', 'pos.reopen'] };
const CASHIER_PERMISSIONS: Permission[] = ['pos.sell', 'pos.pay', 'pos.cash_movement'];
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

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

/** Ana sells a $25.00 taco and takes $100.00 in cash: $75.00 change due. */
async function paidInCash() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ open_shifts: [SHIFT], staff: [ANA, MANAGER, VOID_MANAGER] }),
  );
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commandsOf = (staffId: string, permissions: Permission[]) =>
    createOrderCommands(
      () => Promise.resolve(db),
      { staffId, deviceId: DEVICE, folioPrefix: 'A', permissions },
      () => (clock += 1000),
      () => driver,
    );
  const commands = commandsOf(ANA.id, CASHIER_PERMISSIONS);
  const order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 1 },
  );
  const closed = await commands.pay(order.id, {
    checkId: order.checks[0]?.id ?? '',
    method: 'cash',
    amount: 2500,
    tip: 0,
    tendered: 10000,
  });
  const payment = closed.payments?.[0];
  if (payment === undefined) throw new Error('no payment');
  return { commands, commandsOf, closed, payment };
}

describe('Corregir cambio (#1810)', () => {
  it('the cashier who took the payment corrects it with no PIN: one event, the payment untouched', async () => {
    const { commands, closed, payment } = await paidInCash();
    expect(payment.change).toBe(7500);
    const after = await commands.fixChange(closed.id, { paymentId: payment.id, changeGiven: 500 });
    expect(after.status).toBe('closed');
    expect(after.payments).toEqual(closed.payments);
    const event = after.events?.find((e) => e.kind === 'change_corrected');
    expect(event).toMatchObject({
      by: ANA.id,
      authorized_by: null,
      reason_code: 'change_fix',
      device_id: DEVICE,
      data: { payment_id: payment.id, shift_id: SHIFT.id, change_given: 500, cycle: 0 },
    });
    expect(event?.authorization_proof ?? null).toBeNull();
    expect(drawerChangeFixed([after], new Set([payment.id]))).toBe(7000);
    // a second correction replaces the first
    const again = await commands.fixChange(closed.id, { paymentId: payment.id, changeGiven: 7500 });
    expect(standingFixes(again).get(payment.id)?.data.change_given).toBe(7500);
    expect(drawerChangeFixed([again], new Set([payment.id]))).toBe(0);
  });

  it('asks a manager of anyone else and of a person without pos.cash_movement', async () => {
    const { commandsOf, closed, payment } = await paidInCash();
    const ask = { paymentId: payment.id, changeGiven: 500 };
    const other = commandsOf(id(305), CASHIER_PERMISSIONS);
    await expect(other.fixChange(closed.id, ask)).rejects.toMatchObject({
      code: 'authorization_needed',
    });
    const noCash = commandsOf(ANA.id, ['pos.sell', 'pos.pay']);
    await expect(noCash.fixChange(closed.id, ask)).rejects.toMatchObject({
      code: 'authorization_needed',
    });
  });

  it('with a manager who may reopen: the proof is made for exactly this correction, and the key is zeroed', async () => {
    const { commandsOf, closed, payment } = await paidInCash();
    const other = commandsOf(id(305), CASHIER_PERMISSIONS);
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    const after = await other.fixChange(closed.id, {
      paymentId: payment.id,
      changeGiven: 500,
      authorizer: { staffId: MANAGER.id, keys },
    });
    const event = after.events?.find((e) => e.kind === 'change_corrected');
    expect(event).toMatchObject({ by: id(305), authorized_by: MANAGER.id });
    const message = changeFixAuthorizationMessage(
      MANAGER.id,
      DEVICE,
      event?.id ?? '',
      Date.parse(event?.at ?? ''),
      { orderId: closed.id, cycle: 0, paymentId: payment.id, shiftId: SHIFT.id, changeGiven: 500 },
    );
    expect(event?.authorization_proof).toBe(await hmac(secret, message));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('refuses a manager who may not reopen, and a payment that is not cash, before any proof', async () => {
    const { commands, closed, payment } = await paidInCash();
    const keys = proofKey();
    await expect(
      commands.fixChange(closed.id, {
        paymentId: payment.id,
        changeGiven: 500,
        authorizer: { staffId: VOID_MANAGER.id, keys },
      }),
    ).rejects.toMatchObject({ code: 'approver_not_allowed' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    await expect(
      commands.fixChange(closed.id, { paymentId: id(999), changeGiven: 500 }),
    ).rejects.toMatchObject({ code: 'authorization_needed' });
    await expect(
      commands.fixChange(closed.id, {
        paymentId: id(999),
        changeGiven: 500,
        authorizer: { staffId: MANAGER.id, keys: proofKey() },
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});
