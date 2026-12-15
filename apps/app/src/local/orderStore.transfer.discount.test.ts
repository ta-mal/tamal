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

// A discount's proof is bound to its line's id (contract 5.7): a joined dish is a new line, so
// the discount that goes with it needs a proof made for the copy (#850).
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

/** A tablet whose person holds `permissions`, with two tables that each have a dish. */
async function tablet(permissions: Permission[]) {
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

describe('joining an order with a discounted dish (#850)', () => {
  it('a person who may not discount needs a manager; the copy gets its own proof', async () => {
    const { db, commands, who, a, b } = await tablet(['pos.sell']);
    const gringa = a.lines?.[0]?.id ?? '';
    await commands.discountLine(a.id, gringa, {
      kind: 'percent',
      percent: '10',
      reasonCode: 'regular_customer',
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    await commands.sendOrder(a.id);
    await expect(commands.mergeOrders(a.id, b.id)).rejects.toMatchObject({
      code: 'authorization_needed',
    });
    expect((await readOrder(db, a.id))?.merged_into_order_id).toBeNull();

    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    const joined = await commands.mergeOrders(a.id, b.id, { staffId: MANAGER, keys });
    expect(keys.proofKey.every((x) => x === 0)).toBe(true);
    const copy = joined.lines?.find((l) => l.menu_item_id === GRINGA.id);
    expect(copy?.id).not.toBe(gringa);
    const discount = copy?.discount;
    expect(discount).toMatchObject({
      kind: 'percent',
      percent: '10',
      reason_code: 'regular_customer',
      by: ANA.id,
      authorized_by: MANAGER,
    });
    expect(copy?.changed_at?.discount).toBe(discount?.at);
    const message = discountAuthorizationMessage(
      MANAGER,
      who.deviceId,
      'line_discount',
      copy?.id ?? '',
      Date.parse(discount?.at ?? ''),
      {
        kind: 'percent',
        percent: '10',
        reasonCode: 'regular_customer',
        note: discount?.note ?? null,
      },
    );
    expect(discount?.authorization_proof).toBe(await hmac(secret, message));
    // The price follows the dish: 10 % off the gringa, none off the taco.
    expect(copy?.amounts.discount).toBe(Math.round(GRINGA.price * 0.1));
    expect(joined.totals.discount).toBe(copy?.amounts.discount);
    // The source keeps the discount on its voided line: nothing disappears.
    const old = (await readOrder(db, a.id))?.lines?.find((l) => l.id === gringa);
    expect(old?.void?.reason_code).toBe('merged');
    expect(old?.discount?.kind).toBe('percent');
  });

  it('a person who may discount joins it with no PIN, and a courtesy stays a courtesy', async () => {
    const { commands, a, b } = await tablet(['pos.sell', 'pos.void', 'pos.discount']);
    await commands.discountLine(a.id, a.lines?.[0]?.id ?? '', {
      kind: 'courtesy',
      reasonCode: 'birthday',
    });
    const joined = await commands.mergeOrders(a.id, b.id);
    const copy = joined.lines?.find((l) => l.menu_item_id === GRINGA.id);
    expect(copy?.discount).toMatchObject({ kind: 'courtesy', by: ANA.id, reason_code: 'birthday' });
    expect(copy?.discount?.authorized_by ?? null).toBeNull();
    expect(copy?.amounts.net).toBe(0);
  });
});
