import { centavos, type Permission, type Shift, type Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { authorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver, PrintJob } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const MANAGER = id(301);
const COCINA: Station = {
  id: id(750),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const SHIFT: Shift = {
  id: id(700),
  location_id: LOCATION_ID,
  device_id: id(901),
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};

const jobs: PrintJob[] = [];
const driver: PrintDriver = {
  print: (job) => {
    jobs.push(job);
    return Promise.resolve({ ok: true });
  },
};

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

async function tablet(permissions: Permission[] = WHO.permissions) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_shifts: [SHIFT], staff: [ANA], stations: [COCINA] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    { ...WHO, permissions },
    () => (clock += 1000),
    () => driver,
  );
  const order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  return { db, commands, order };
}

const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });
const why = { reasonCode: 'charged_wrong', note: 'Eran $30' };

describe('reversing a payment on the tablet (#803)', () => {
  it('saves the reversal with a proof made for this payment, forgets the key and owes again', async () => {
    const { db, commands, order } = await tablet();
    const part = await commands.pay(order.id, {
      checkId: order.checks[0]?.id ?? '',
      method: 'cash',
      amount: 2000,
      tip: 0,
      tendered: 2000,
    });
    const paymentId = part.payments?.[0]?.id ?? '';
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);

    const after = await commands.reversePayment(order.id, paymentId, {
      ...why,
      authorizer: { staffId: MANAGER, keys },
    });

    const reversal = after.payments?.[0]?.reversal;
    expect(reversal).toMatchObject({
      by: ANA.id,
      authorized_by: MANAGER,
      reason_code: 'charged_wrong',
      note: 'Eran $30',
    });
    const at = Date.parse(reversal?.at ?? '');
    const message = authorizationMessage(MANAGER, WHO.deviceId, 'reversal', paymentId, at);
    expect(reversal?.authorization_proof).toBe(await hmac(secret, message));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    expect(after.totals.due).toBe(5000);
    expect((await readOrder(db, order.id))?.payments?.[0]?.reversal).not.toBeNull();
    const [pending] = await db.query(`SELECT rev FROM order_pending WHERE order_id = ?`, [
      order.id,
    ]);
    expect(Number(pending?.rev)).toBeGreaterThan(1);
  });

  it('refuses a person who may not take payments and still forgets the key', async () => {
    const { commands, order } = await tablet(['pos.sell']);
    const keys = proofKey();
    await expect(
      commands.reversePayment(order.id, id(1), { ...why, authorizer: { staffId: MANAGER, keys } }),
    ).rejects.toMatchObject({ code: 'pay_permission_missing' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('refuses a payment of a closed order, an unknown one or a second reversal', async () => {
    const { commands, order } = await tablet();
    const closed = await commands.pay(order.id, {
      checkId: order.checks[0]?.id ?? '',
      method: 'cash',
      amount: 5000,
      tip: 0,
      tendered: 5000,
    });
    const paymentId = closed.payments?.[0]?.id ?? '';
    const ask = () => ({ ...why, authorizer: { staffId: MANAGER, keys: proofKey() } });
    await expect(commands.reversePayment(order.id, paymentId, ask())).rejects.toMatchObject({
      code: 'order_not_open',
    });
    await commands.reopenOrder(order.id, {
      reasonCode: 'other',
      note: null,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    await expect(commands.reversePayment(order.id, id(1), ask())).rejects.toMatchObject({
      code: 'payment_not_found',
    });
    await commands.reversePayment(order.id, paymentId, ask());
    await expect(commands.reversePayment(order.id, paymentId, ask())).rejects.toMatchObject({
      code: 'already_reversed',
    });
  });

  it('a reversed cash payment never opens the drawer; the card that replaces it does not either', async () => {
    jobs.length = 0;
    const { commands, order } = await tablet();
    const check = order.checks[0]?.id ?? '';
    const cashed = await commands.pay(order.id, {
      checkId: check,
      method: 'cash',
      amount: 5000,
      tip: 0,
      tendered: 5000,
    });
    await commands.reopenOrder(order.id, {
      reasonCode: 'other',
      note: null,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    await commands.reversePayment(order.id, cashed.payments?.[0]?.id ?? '', {
      ...why,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    const paid = await commands.pay(order.id, {
      checkId: check,
      method: 'card',
      amount: 5000,
      tip: 0,
      reference: '4242',
    });
    expect(paid.status).toBe('closed');
    await commands.printReceipt(order.id);
    const receipt = jobs.find((j) => j.document === 'receipt');
    expect(receipt?.ticket.openDrawer).toBeUndefined();
  });
});
