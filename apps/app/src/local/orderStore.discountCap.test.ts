import type { Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { discountAuthorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, GRINGA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// TM-2111 (proposed, recommended default "tope-descuento", waiter loop r118): a manager's PIN for a
// percent off the whole bill allows the pesos shown on the sheet, never more.
const MANAGER = id(301);
const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };
const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

/** Mesa 1 with a Gringa ($65.00) and Mesa 2 with a taco ($25.00). */
async function tablet(permissions: Permission[] = ['pos.sell']) {
  const who = { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions };
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      menu_items: [PASTOR, GRINGA, AGUA],
      staff: [
        ANA,
        {
          ...ANA,
          id: MANAGER,
          display_name: 'Marisol',
          role: 'manager',
          permissions: ['pos.sell', 'pos.void', 'pos.discount'],
        },
      ],
      stations: [COCINA],
      tables: [
        { id: id(401), area_id: id(400), label: '1', version: 1 },
        { id: id(402), area_id: id(400), label: '2', version: 1 },
      ],
      open_orders: [],
    }),
  );
  let clock = Date.parse('2026-12-14T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    who,
    () => (clock += 1000),
    () => driver,
  );
  const a = await commands.addDish({ orderId: null, tableId: id(401) }, { menuItemId: GRINGA.id });
  const b = await commands.addDish({ orderId: null, tableId: id(402) }, { menuItemId: PASTOR.id });
  return { db, commands, who, a, b };
}

const half = (keys: PinKeys = proofKey()) => ({
  kind: 'percent' as const,
  percent: '50',
  reasonCode: 'promo',
  authorizer: { staffId: MANAGER, keys },
});

describe('a whole-bill percent allowed by a PIN is capped at the pesos shown (TM-2111)', () => {
  it('carries the cap it was worth then, and the proof signs it', async () => {
    const { commands, who, a } = await tablet();
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    const after = await commands.discountOrder(a.id, half(keys));
    expect(after.discount).toMatchObject({ kind: 'percent', percent: '50', cap: 3250 });
    expect(after.totals.discount).toBe(3250);
    const message = discountAuthorizationMessage(
      MANAGER,
      who.deviceId,
      'order_discount',
      a.id,
      Date.parse(after.discount?.at ?? ''),
      { kind: 'percent', percent: '50', cap: 3250, reasonCode: 'promo', note: null },
    );
    expect(after.discount?.authorization_proof).toBe(await hmac(secret, message));
  });

  it('a dish rung after the PIN never takes it past the cap', async () => {
    const { db, commands, a } = await tablet();
    await commands.discountOrder(a.id, half());
    const after = await commands.addDish(
      { orderId: a.id, tableId: id(401) },
      { menuItemId: AGUA.id },
    );
    expect(after.totals).toMatchObject({ gross: 9500, discount: 3250, total: 6250 });
    expect((await readOrder(db, a.id))?.totals.discount).toBe(3250);
  });

  it('a new PIN widens it to what it is worth now', async () => {
    const { commands, a } = await tablet();
    await commands.discountOrder(a.id, half());
    await commands.addDish({ orderId: a.id, tableId: id(401) }, { menuItemId: AGUA.id });
    const wider = await commands.discountOrder(a.id, half());
    expect(wider.discount?.cap).toBe(4750);
    expect(wider.totals.discount).toBe(4750);
  });

  it('a dish taken off lowers it under the cap', async () => {
    const { commands, a } = await tablet();
    const withAgua = await commands.addDish(
      { orderId: a.id, tableId: id(401) },
      { menuItemId: AGUA.id },
    );
    await commands.discountOrder(a.id, half());
    const agua = withAgua.lines?.find((l) => l.menu_item_id === AGUA.id)?.id ?? '';
    const after = await commands.removeDish(a.id, agua);
    expect(after.discount?.cap).toBe(4750);
    expect(after.totals.discount).toBe(3250);
  });

  it('a person who may discount gives it on their own name, uncapped', async () => {
    const { commands, a } = await tablet(['pos.sell', 'pos.discount']);
    const mine = await commands.discountOrder(a.id, {
      kind: 'percent',
      percent: '50',
      reasonCode: 'promo',
    });
    expect(mine.discount?.cap ?? null).toBeNull();
    const after = await commands.addDish(
      { orderId: a.id, tableId: id(401) },
      { menuItemId: AGUA.id },
    );
    expect(after.totals.discount).toBe(4750);
  });

  it('#2001: the PIN that allows a join gives the capped percent again at its new worth', async () => {
    const { who, commands, a, b } = await tablet(['pos.sell', 'pos.void']);
    await commands.discountOrder(a.id, half());
    await expect(commands.mergeOrders(b.id, a.id)).rejects.toMatchObject({
      code: 'authorization_needed',
    });
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    const joined = await commands.mergeOrders(b.id, a.id, { staffId: MANAGER, keys });
    expect(joined.totals.gross).toBe(9000);
    expect(joined.discount).toMatchObject({ percent: '50', cap: 4500, authorized_by: MANAGER });
    expect(joined.totals.discount).toBe(4500);
    const message = discountAuthorizationMessage(
      MANAGER,
      who.deviceId,
      'order_discount',
      a.id,
      Date.parse(joined.discount?.at ?? ''),
      { kind: 'percent', percent: '50', cap: 4500, reasonCode: 'promo', note: null },
    );
    expect(joined.discount?.authorization_proof).toBe(await hmac(secret, message));
  });

  it('#2001: the join PIN widens the cap by the dishes that come in, not the ones held back', async () => {
    const { commands, a, b } = await tablet(['pos.sell', 'pos.void']);
    await commands.discountOrder(a.id, half());
    // An Agua ($30.00) rung after the PIN stays held at the $32.50 cap.
    await commands.addDish({ orderId: a.id, tableId: id(401) }, { menuItemId: AGUA.id });
    const joined = await commands.mergeOrders(b.id, a.id, { staffId: MANAGER, keys: proofKey() });
    expect(joined.totals.gross).toBe(12000);
    // $32.50 + 50 % of the $25.00 taco: never the $60.00 of the whole bill nobody saw.
    expect(joined.discount?.cap).toBe(4500);
    expect(joined.totals.discount).toBe(4500);
  });

  it('#2001: a join by a person who may discount gives the percent on their name', async () => {
    const { commands, a, b } = await tablet(['pos.sell', 'pos.discount']);
    await commands.discountOrder(a.id, half());
    const joined = await commands.mergeOrders(b.id, a.id);
    expect(joined.discount).toMatchObject({ percent: '50', by: ANA.id, authorized_by: null });
    expect(joined.discount?.cap ?? null).toBeNull();
    expect(joined.totals.discount).toBe(4500);
  });
});
