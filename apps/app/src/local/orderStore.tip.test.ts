import type { Permission, Shift } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { type PinKeys, tipAuthorizationMessage } from '../pin/pinCrypto';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// #858 (proposed): the tips of a check over 30 % of its total need a person who may discount or
// a manager's PIN. The order here is 2 tacos: 5000 centavos.
const MANAGER = id(301);
const TABLE_ID = id(401);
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

const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

async function tablet(permissions: Permission[] = ['pos.sell', 'pos.pay']) {
  const who = { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions };
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_shifts: [SHIFT] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    who,
    () => (clock += 1000),
  );
  const order = await commands.addDish(
    { orderId: null, tableId: TABLE_ID },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  const checkId = order.checks[0]?.id ?? '';
  return { db, commands, order, who, checkId };
}

const cash = (checkId: string, amount: number, tip: number) => ({
  checkId,
  method: 'cash' as const,
  amount,
  tip,
  tendered: amount + tip,
});

describe('a big tip on the tablet', () => {
  it('up to 30 % of the check needs nobody', async () => {
    const { commands, order, checkId } = await tablet();
    const paid = await commands.pay(order.id, cash(checkId, 5000, 1500));
    expect(paid.payments?.[0]).toMatchObject({ tip: 1500, tip_approval: null });
  });

  it('over 30 % is refused here for a person who may not discount, with no manager PIN', async () => {
    const { db, commands, order, checkId } = await tablet();
    await expect(commands.pay(order.id, cash(checkId, 5000, 1501))).rejects.toMatchObject({
      code: 'authorization_needed',
    });
    expect((await readOrder(db, order.id))?.payments).toEqual([]);
  });

  it('over 30 % goes through on their own name for a person who holds pos.discount', async () => {
    const { commands, order, checkId } = await tablet(['pos.sell', 'pos.pay', 'pos.discount']);
    const paid = await commands.pay(order.id, cash(checkId, 5000, 2500));
    expect(paid.payments?.[0]).toMatchObject({ tip: 2500, tip_approval: null });
  });

  it('a manager PIN allows it: the proof is for this payment and tip, the key is forgotten', async () => {
    const { commands, order, checkId, who } = await tablet();
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    const paid = await commands.pay(order.id, {
      ...cash(checkId, 5000, 2500),
      authorizer: { staffId: MANAGER, keys },
    });
    const payment = paid.payments?.[0];
    expect(payment?.tip_approval?.authorized_by).toBe(MANAGER);
    const message = tipAuthorizationMessage(
      MANAGER,
      who.deviceId,
      payment?.id ?? '',
      Date.parse(payment?.created_at ?? ''),
      2500,
    );
    expect(payment?.tip_approval?.authorization_proof).toBe(await hmac(secret, message));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('the tips of a check add up: a second tip that passes 30 % needs the PIN', async () => {
    const { commands, order, checkId } = await tablet();
    await commands.pay(order.id, cash(checkId, 2500, 1000));
    await expect(commands.pay(order.id, cash(checkId, 2500, 600))).rejects.toMatchObject({
      code: 'authorization_needed',
    });
  });

  it('forgets the key also when the payment is refused', async () => {
    const { commands, order, checkId } = await tablet();
    const keys = proofKey();
    await expect(
      commands.pay(order.id, {
        ...cash(checkId, 5001, 2500),
        authorizer: { staffId: MANAGER, keys },
      }),
    ).rejects.toMatchObject({ code: 'over_due' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('a manager PIN for a small tip is not used and the key is forgotten', async () => {
    const { commands, order, checkId } = await tablet();
    const keys = proofKey();
    const paid = await commands.pay(order.id, {
      ...cash(checkId, 5000, 500),
      authorizer: { staffId: MANAGER, keys },
    });
    expect(paid.payments?.[0]?.tip_approval).toBeNull();
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });
});
