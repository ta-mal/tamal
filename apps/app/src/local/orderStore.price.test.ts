import type { MenuItem, Permission } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { authorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands, PosError } from './orderStore';
import { readOrder } from './queries';

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const MANAGER = id(301);
// The fish of the day: open price, with a floor of 150 pesos.
const FISH = {
  ...PASTOR,
  id: id(211),
  name: 'Pescado del día',
  open_price: true,
  min_price: 15000,
} as MenuItem;
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ menu_items: [FISH], staff: [ANA] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => driver,
  );
  return { db, commands };
}

const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

describe('a price under the dish floor, allowed with a manager PIN (#750)', () => {
  it('stores the approval with a proof made for this line and instant, then forgets the key', async () => {
    const { db, commands } = await tablet();
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);

    const order = await commands.addDish(
      { orderId: null, tableId: id(401) },
      {
        menuItemId: FISH.id,
        unitPrice: 10000,
        priceApproval: { staffId: MANAGER, keys },
      },
    );

    const line = order.lines?.[0];
    expect(line?.price).toBe(10000);
    expect(line?.price_approval).toMatchObject({ authorized_by: MANAGER });
    const at = Date.parse(line?.price_approval?.at ?? '');
    const message = authorizationMessage(MANAGER, WHO.deviceId, 'line_price', line?.id ?? '', at);
    expect(line?.price_approval?.authorization_proof).toBe(await hmac(secret, message));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    // On the disk, and the line is the one the proof was made for.
    expect((await readOrder(db, order.id))?.lines?.[0]?.price_approval?.authorized_by).toBe(
      MANAGER,
    );
  });

  it('is asked for again when the same dish is added to an open order', async () => {
    const { commands } = await tablet();
    const first = await commands.addDish(
      { orderId: null, tableId: id(401) },
      {
        menuItemId: FISH.id,
        unitPrice: 10000,
        priceApproval: { staffId: MANAGER, keys: proofKey() },
      },
    );
    const refused = await commands
      .addDish({ orderId: first.id, tableId: id(401) }, { menuItemId: FISH.id, unitPrice: 10000 })
      .catch((e: unknown) => e);
    expect((refused as PosError).code).toBe('price_too_low');
  });

  it('still forgets the key when the line is refused, and never puts it in the message', async () => {
    const { commands } = await tablet();
    const keys = proofKey();
    const secret = toBase64(keys.proofKey);
    const failure = await commands
      .addDish(
        { orderId: null, tableId: id(401) },
        { menuItemId: FISH.id, unitPrice: 0, priceApproval: { staffId: MANAGER, keys } },
      )
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(PosError);
    expect((failure as Error).message).not.toContain(secret);
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('changes an unsent line to a low price with a new approval, and zeroes the key', async () => {
    const { commands } = await tablet();
    const fair = await commands.addDish(
      { orderId: null, tableId: id(401) },
      { menuItemId: FISH.id, unitPrice: 15000 },
    );
    const keys = proofKey();
    const after = await commands.replaceDish(fair.id, fair.lines?.[0]?.id ?? '', {
      menuItemId: FISH.id,
      unitPrice: 12000,
      priceApproval: { staffId: MANAGER, keys },
    });
    const live = (after.lines ?? []).filter((l) => l.superseded_by == null);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ price: 12000, price_approval: { authorized_by: MANAGER } });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });
});
