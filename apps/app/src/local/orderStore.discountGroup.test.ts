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

// TM-2277 (waiter loop r155): a coupon for the food alone ("Solo comida" on the whole bill), and
// one Descuento with one manager PIN for several dishes, each with its own proof.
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

/** Mesa 1: a Gringa ($65.00), a taco ($25.00) and an agua ($30.00). Mesa 2: a taco. */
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
  let clock = Date.parse('2027-01-01T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    who,
    () => (clock += 1000),
    () => driver,
  );
  const at1 = { orderId: null, tableId: id(401) };
  const first = await commands.addDish(at1, { menuItemId: GRINGA.id });
  await commands.addDish({ orderId: first.id, tableId: id(401) }, { menuItemId: PASTOR.id });
  const a = await commands.addDish(
    { orderId: first.id, tableId: id(401) },
    { menuItemId: AGUA.id },
  );
  const b = await commands.addDish({ orderId: null, tableId: id(402) }, { menuItemId: PASTOR.id });
  const lineOf = (menuItemId: string) =>
    (a.lines ?? []).find((l) => l.menu_item_id === menuItemId)?.id ?? '';
  return { commands, who, a, b, lineOf };
}

describe('a line keeps the kind its menu item had when it was rung (TM-2277)', () => {
  it('copies the kind at ring, and a change of the dish keeps it', async () => {
    const { commands, a, lineOf } = await tablet();
    const kinds = Object.fromEntries((a.lines ?? []).map((l) => [l.menu_item_id, l.kind]));
    expect(kinds).toEqual({ [GRINGA.id]: 'dish', [PASTOR.id]: 'dish', [AGUA.id]: 'drink' });
    const changed = await commands.replaceDish(a.id, lineOf(AGUA.id), {
      menuItemId: AGUA.id,
      qty: 2,
    });
    const now = (changed.lines ?? []).filter((l) => l.superseded_by == null && l.void == null);
    expect(now.find((l) => l.menu_item_id === AGUA.id)?.kind).toBe('drink');
  });
});

describe('"Solo comida" on the whole bill (TM-2277)', () => {
  it('a manager PIN caps it at what the food is worth and signs the group', async () => {
    const { commands, who, a } = await tablet();
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    const after = await commands.discountOrder(a.id, {
      kind: 'percent',
      percent: '20',
      scope: 'food',
      reasonCode: 'promo',
      authorizer: { staffId: MANAGER, keys },
    });
    // 20 % of $90.00 of food: the agua takes none of it.
    expect(after.discount).toMatchObject({ percent: '20', scope: 'food', cap: 1800 });
    expect(after.totals).toMatchObject({ gross: 12000, discount: 1800, total: 10200 });
    const message = discountAuthorizationMessage(
      MANAGER,
      who.deviceId,
      'order_discount',
      a.id,
      Date.parse(after.discount?.at ?? ''),
      { kind: 'percent', percent: '20', cap: 1800, scope: 'food', reasonCode: 'promo', note: null },
    );
    expect(message).toContain('\n20/1800@food\n');
    expect(after.discount?.authorization_proof).toBe(await hmac(secret, message));
    expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
  });

  it('the cap is the group’s worth even over a discount for all of it', async () => {
    const { commands, a } = await tablet();
    const pin = { staffId: MANAGER, keys: proofKey() };
    await commands.discountOrder(a.id, {
      kind: 'percent',
      percent: '10',
      reasonCode: 'promo',
      authorizer: pin,
    });
    const drinks = await commands.discountOrder(a.id, {
      kind: 'percent',
      percent: '50',
      scope: 'drinks',
      reasonCode: 'promo',
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    // 50 % of the $30.00 agua, never of the $120.00 the discount for all of it covered.
    expect(drinks.discount).toMatchObject({ scope: 'drinks', cap: 1500 });
    expect(drinks.totals.discount).toBe(1500);
  });

  it('refuses a group on an amount or a dish', async () => {
    const { commands, a, lineOf } = await tablet(['pos.sell', 'pos.discount']);
    await expect(
      commands.discountOrder(a.id, {
        kind: 'amount',
        amount: 500,
        scope: 'food',
        reasonCode: 'promo',
      }),
    ).rejects.toMatchObject({ code: 'discount_invalid' });
    await expect(
      commands.discountLine(a.id, lineOf(GRINGA.id), {
        kind: 'percent',
        percent: '20',
        scope: 'food',
        reasonCode: 'promo',
      }),
    ).rejects.toMatchObject({ code: 'discount_invalid' });
  });

  it('a join PIN keeps the group and widens the cap by the food that comes in', async () => {
    const { commands, a, b } = await tablet(['pos.sell', 'pos.void']);
    await commands.discountOrder(a.id, {
      kind: 'percent',
      percent: '50',
      scope: 'food',
      reasonCode: 'promo',
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    const joined = await commands.mergeOrders(b.id, a.id, { staffId: MANAGER, keys: proofKey() });
    // $45.00 of the food on Mesa 1, plus 50 % of the $25.00 taco that came in.
    expect(joined.discount).toMatchObject({ scope: 'food', cap: 5750 });
    expect(joined.totals.discount).toBe(5750);
  });
});

describe('one Descuento, one PIN, several dishes (TM-2277)', () => {
  it('gives each dish its own discount and its own proof from one PIN', async () => {
    const { commands, who, a, lineOf } = await tablet();
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    const ids = [lineOf(GRINGA.id), lineOf(PASTOR.id)];
    const { order, skipped } = await commands.discountLines(a.id, ids, {
      kind: 'percent',
      percent: '20',
      reasonCode: 'promo',
      authorizer: { staffId: MANAGER, keys },
    });
    expect(skipped).toEqual([]);
    expect(order.totals.discount).toBe(1800);
    for (const lineId of ids) {
      const given = order.lines?.find((l) => l.id === lineId)?.discount;
      expect(given).toMatchObject({ percent: '20', by: ANA.id, authorized_by: MANAGER });
      const message = discountAuthorizationMessage(
        MANAGER,
        who.deviceId,
        'line_discount',
        lineId,
        Date.parse(given?.at ?? ''),
        { kind: 'percent', percent: '20', reasonCode: 'promo', note: null },
      );
      expect(given?.authorization_proof).toBe(await hmac(secret, message));
    }
    expect(order.lines?.find((l) => l.id === lineOf(AGUA.id))?.discount ?? null).toBeNull();
    expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
  });

  it('skips a dish that is already a courtesy and says which', async () => {
    const { commands, a, lineOf } = await tablet();
    await commands.discountLine(a.id, lineOf(PASTOR.id), {
      kind: 'courtesy',
      reasonCode: 'promo',
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    const { order, skipped } = await commands.discountLines(
      a.id,
      [lineOf(GRINGA.id), lineOf(PASTOR.id)],
      {
        kind: 'percent',
        percent: '20',
        reasonCode: 'promo',
        authorizer: { staffId: MANAGER, keys: proofKey() },
      },
    );
    expect(skipped).toEqual([{ lineId: lineOf(PASTOR.id), code: 'courtesy_kept' }]);
    expect(order.lines?.find((l) => l.id === lineOf(PASTOR.id))?.discount?.kind).toBe('courtesy');
    expect(order.lines?.find((l) => l.id === lineOf(GRINGA.id))?.discount?.percent).toBe('20');
  });

  it('a person who may discount gives it on their own name, with no PIN', async () => {
    const { commands, a, lineOf } = await tablet(['pos.sell', 'pos.discount']);
    const { order } = await commands.discountLines(a.id, [lineOf(GRINGA.id), lineOf(PASTOR.id)], {
      kind: 'courtesy',
      reasonCode: 'promo',
    });
    const given = (order.lines ?? []).filter((l) => l.discount != null).map((l) => l.discount);
    expect(given).toHaveLength(2);
    expect(given.every((d) => d?.authorized_by == null && d?.authorization_proof == null)).toBe(
      true,
    );
    expect(order.totals.total).toBe(3000);
  });

  it('anyone else needs the PIN', async () => {
    const { commands, a, lineOf } = await tablet();
    await expect(
      commands.discountLines(a.id, [lineOf(GRINGA.id), lineOf(PASTOR.id)], {
        kind: 'percent',
        percent: '20',
        reasonCode: 'promo',
      }),
    ).rejects.toMatchObject({ code: 'authorization_needed' });
  });
});
