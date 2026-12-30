import type { Permission, PosStaff, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { discountAuthorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, GRINGA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands, PosError } from './orderStore';
import { readOrder } from './queries';

const MANAGER = id(301);
const COOK = id(302);
/** The manager who may discount (`pos.discount`), and a person who may not. */
const MANAGER_STAFF = {
  ...ANA,
  id: MANAGER,
  display_name: 'Marisol',
  role: 'manager',
  permissions: ['pos.sell', 'pos.discount', 'pos.void'],
} satisfies PosStaff;
const COOK_STAFF = {
  ...ANA,
  id: COOK,
  display_name: 'Beto',
  role: 'waiter',
  permissions: ['pos.sell'],
} satisfies PosStaff;
const GONE = id(303);
const GONE_STAFF = {
  ...MANAGER_STAFF,
  id: GONE,
  display_name: 'Rosa',
  is_active: false,
} satisfies PosStaff;
const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

/** A tablet whose person holds `permissions`, with a taco, a gringa and an agua on one order. */
async function tablet(permissions: Permission[] = ['pos.sell', 'pos.pay']) {
  const who = { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions };
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      menu_items: [PASTOR, GRINGA, AGUA],
      staff: [ANA, MANAGER_STAFF, COOK_STAFF, GONE_STAFF],
      stations: [COCINA],
    }),
  );
  let clock = Date.parse('2026-12-14T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    who,
    () => (clock += 1000),
    () => driver,
  );
  let order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id },
  );
  order = await commands.addDish(
    { orderId: order.id, tableId: id(401) },
    { menuItemId: GRINGA.id },
  );
  order = await commands.addDish({ orderId: order.id, tableId: id(401) }, { menuItemId: AGUA.id });
  return { db, commands, order, who };
}

const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });
const lineOf = (order: { lines?: { menu_item_id: string; id: string }[] }, itemId: string) =>
  order.lines?.find((l) => l.menu_item_id === itemId)?.id ?? '';

describe('discounts and courtesies (#169)', () => {
  it('a person who may discount takes 10 % off a line: stored with who and why, no PIN', async () => {
    const { db, commands, order } = await tablet(['pos.sell', 'pos.discount']);
    const gringa = lineOf(order, GRINGA.id);
    const after = await commands.discountLine(order.id, gringa, {
      kind: 'percent',
      percent: '10',
      reasonCode: 'regular_customer',
    });
    const line = after.lines?.find((l) => l.id === gringa);
    expect(line?.discount).toMatchObject({
      kind: 'percent',
      percent: '10',
      reason_code: 'regular_customer',
      by: ANA.id,
    });
    expect(line?.discount?.authorized_by ?? null).toBeNull();
    expect(line?.changed_at?.discount).toBeTruthy();
    expect(line?.amounts).toMatchObject({ gross: 6500, discount: 650, net: 5850 });
    expect(after.totals).toMatchObject({ discount: 650, total: 11350 });
    expect((await readOrder(db, order.id))?.totals.discount).toBe(650);
  });

  it('refuses without the permission and without a manager: nothing changes', async () => {
    const { commands, order } = await tablet();
    const err = await commands
      .discountOrder(order.id, { kind: 'percent', percent: '10', reasonCode: 'x' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PosError);
    expect((err as PosError).code).toBe('authorization_needed');
  });

  it('a manager PIN allows it: the proof is for this line and instant, the key is forgotten', async () => {
    const { commands, order, who } = await tablet();
    const gringa = lineOf(order, GRINGA.id);
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    const after = await commands.discountLine(order.id, gringa, {
      kind: 'amount',
      amount: 500,
      reasonCode: 'regular_customer',
      authorizer: { staffId: MANAGER, keys },
    });
    const discount = after.lines?.find((l) => l.id === gringa)?.discount;
    expect(discount).toMatchObject({
      kind: 'amount',
      amount: 500,
      by: ANA.id,
      authorized_by: MANAGER,
    });
    // #847: the proof signs the kind and value, so a proof for 500 centavos is no other's
    const message = discountAuthorizationMessage(
      MANAGER,
      who.deviceId,
      'line_discount',
      gringa,
      Date.parse(discount?.at ?? ''),
      { kind: 'amount', amount: 500, reasonCode: 'regular_customer', note: null },
    );
    expect(discount?.authorization_proof).toBe(await hmac(secret, message));
    // #920: and the reason and the note, so a proof for one is no other's
    for (const other of [
      { kind: 'amount', amount: 5000, reasonCode: 'regular_customer', note: null },
      { kind: 'courtesy', reasonCode: 'regular_customer', note: null },
      { kind: 'percent', percent: '5', reasonCode: 'regular_customer', note: null },
      { kind: 'amount', amount: 500, reasonCode: 'promo', note: null },
      { kind: 'amount', amount: 500, reasonCode: 'regular_customer', note: 'otra cosa' },
    ] as const) {
      const wrong = discountAuthorizationMessage(
        MANAGER,
        who.deviceId,
        'line_discount',
        gringa,
        Date.parse(discount?.at ?? ''),
        other,
      );
      expect(discount?.authorization_proof).not.toBe(await hmac(secret, wrong));
    }
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('a courtesy makes the line free and needs a reason', async () => {
    const { commands, order } = await tablet(['pos.sell', 'pos.discount']);
    const agua = lineOf(order, AGUA.id);
    const missing = await commands
      .discountLine(order.id, agua, { kind: 'courtesy', reasonCode: '' })
      .catch((e: unknown) => e);
    expect((missing as PosError).code).toBe('reason_needed');
    const after = await commands.discountLine(order.id, agua, {
      kind: 'courtesy',
      reasonCode: 'birthday',
    });
    expect(after.lines?.find((l) => l.id === agua)?.amounts).toMatchObject({
      discount: 3000,
      net: 0,
    });
    expect(after.totals.total).toBe(9000);
  });

  it('a discount on the whole check with odd centavos still adds up exactly', async () => {
    const { commands, order, who } = await tablet(['pos.sell', 'pos.discount']);
    expect(who.permissions).toContain('pos.discount');
    const after = await commands.discountOrder(order.id, {
      kind: 'percent',
      percent: '33.3333',
      reasonCode: 'promo',
    });
    // 12000 x 33.3333 % = 3999.996: one rounding, at the end, to 4000.
    expect(after.totals).toMatchObject({ gross: 12000, discount: 4000, total: 8000 });
    const lines = (after.lines ?? []).filter((l) => l.void == null && l.superseded_by == null);
    expect(lines.reduce((sum, l) => sum + l.amounts.discount, 0)).toBe(4000);
    expect(lines.reduce((sum, l) => sum + l.amounts.net, 0)).toBe(8000);
    expect(after.discount?.reason_code).toBe('promo');
  });

  it('the order discount is proved as the order discount', async () => {
    const { commands, order, who } = await tablet();
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    const after = await commands.discountOrder(order.id, {
      kind: 'percent',
      percent: '10',
      reasonCode: 'promo',
      authorizer: { staffId: MANAGER, keys },
    });
    const message = discountAuthorizationMessage(
      MANAGER,
      who.deviceId,
      'order_discount',
      order.id,
      Date.parse(after.discount?.at ?? ''),
      // TM-2111: a whole-bill percent a manager allows signs its cap, 10 % of $120.00
      { kind: 'percent', percent: '10', cap: 1200, reasonCode: 'promo', note: null },
    );
    expect(after.discount?.authorization_proof).toBe(await hmac(secret, message));
    expect(after.changed_at?.discount).toBeTruthy();
  });

  it('the proof signs the note too (#920)', async () => {
    const { commands, order, who } = await tablet();
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    const after = await commands.discountOrder(order.id, {
      kind: 'percent',
      percent: '10',
      reasonCode: 'promo',
      note: 'Cumpleaños\nde Ana',
      authorizer: { staffId: MANAGER, keys },
    });
    const at = Date.parse(after.discount?.at ?? '');
    const signed = (note: string | null) =>
      discountAuthorizationMessage(MANAGER, who.deviceId, 'order_discount', order.id, at, {
        kind: 'percent',
        percent: '10',
        cap: 1200, // TM-2111
        reasonCode: 'promo',
        note,
      });
    expect(after.discount?.authorization_proof).toBe(
      await hmac(secret, signed('Cumpleaños\nde Ana')),
    );
    expect(after.discount?.authorization_proof).not.toBe(await hmac(secret, signed(null)));
  });

  it('refuses an authorizer who does not hold pos.discount, and forgets the key (#920)', async () => {
    const { commands, order } = await tablet();
    const gringa = lineOf(order, GRINGA.id);
    // #931: one who may not, one the tablet never heard of, one who may but has left.
    for (const staffId of [COOK, id(999), GONE]) {
      const keys = proofKey();
      const err = await commands
        .discountLine(order.id, gringa, {
          kind: 'percent',
          percent: '10',
          reasonCode: 'promo',
          authorizer: { staffId, keys },
        })
        .catch((e: unknown) => e);
      expect((err as PosError).code).toBe('authorization_needed');
      expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    }
    const stored = await commands.discountOrder(order.id, {
      kind: 'percent',
      percent: '5',
      reasonCode: 'promo',
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    expect(stored.discount?.authorized_by).toBe(MANAGER);
  });

  it('refuses a reason that is not a contract code, and forgets the key (#920)', async () => {
    const { commands, order } = await tablet(['pos.sell', 'pos.discount']);
    const gringa = lineOf(order, GRINGA.id);
    for (const reasonCode of ['Promo', 'a b', 'a\nb', 'x'.repeat(61), 'cortesía']) {
      const keys = proofKey();
      const err = await commands
        .discountLine(order.id, gringa, {
          kind: 'courtesy',
          reasonCode,
          authorizer: { staffId: MANAGER, keys },
        })
        .catch((e: unknown) => e);
      expect((err as PosError).code).toBe('reason_needed');
      expect(keys.proofKey.every((b) => b === 0)).toBe(true);
      const own = await commands
        .discountLine(order.id, gringa, { kind: 'courtesy', reasonCode })
        .catch((e: unknown) => e);
      expect((own as PosError).code).toBe('reason_needed');
    }
  });

  it('refuses a value the contract would not carry, and forgets the key anyway', async () => {
    const { commands, order } = await tablet();
    const gringa = lineOf(order, GRINGA.id);
    for (const bad of [
      { kind: 'percent', percent: '0' },
      { kind: 'percent', percent: '100.5' },
      { kind: 'percent', percent: '10.12345' },
      { kind: 'percent', percent: 'diez' },
      { kind: 'amount', amount: 0 },
      { kind: 'amount', amount: 12.5 },
    ] as const) {
      const keys = proofKey();
      const err = await commands
        .discountLine(order.id, gringa, {
          ...bad,
          reasonCode: 'x',
          authorizer: { staffId: MANAGER, keys },
        })
        .catch((e: unknown) => e);
      expect((err as PosError).code).toBe('discount_invalid');
      expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    }
  });

  it('taking a discount off clears it with a newer clock, and needs no PIN', async () => {
    const { commands, order } = await tablet(['pos.sell', 'pos.discount']);
    const gringa = lineOf(order, GRINGA.id);
    const given = await commands.discountLine(order.id, gringa, {
      kind: 'percent',
      percent: '10',
      reasonCode: 'x',
    });
    const first = given.lines?.find((l) => l.id === gringa)?.changed_at?.discount ?? '';
    const off = await commands.removeLineDiscount(order.id, gringa);
    const line = off.lines?.find((l) => l.id === gringa);
    expect(line?.discount).toBeNull();
    expect(Date.parse(line?.changed_at?.discount ?? '')).toBeGreaterThan(Date.parse(first));
    expect(off.totals.discount).toBe(0);

    await commands.discountOrder(order.id, { kind: 'percent', percent: '5', reasonCode: 'x' });
    const clean = await commands.removeOrderDiscount(order.id);
    expect(clean.discount).toBeNull();
    expect(clean.changed_at?.discount).toBeTruthy();
    expect(clean.totals.discount).toBe(0);
  });

  it('taking a discount off leaves a trail: who, when, what it was (#847)', async () => {
    const { commands, order, who } = await tablet(['pos.sell', 'pos.discount']);
    const gringa = lineOf(order, GRINGA.id);
    await commands.discountLine(order.id, gringa, { kind: 'courtesy', reasonCode: 'promo' });
    const off = await commands.removeLineDiscount(order.id, gringa);
    const [first] = (off.events ?? []).filter((e) => e.kind === 'discount_removed');
    expect(first).toMatchObject({
      by: who.staffId,
      device_id: who.deviceId,
      data: { line_id: gringa, kind: 'courtesy', reason_code: 'promo' },
    });
    // the event's instant is the removal's own clock: later than the discount it removed
    const clock = off.lines?.find((l) => l.id === gringa)?.changed_at?.discount;
    expect(first?.at).toBe(clock);

    await commands.discountOrder(order.id, {
      kind: 'percent',
      percent: '5',
      reasonCode: 'promo',
    });
    const clean = await commands.removeOrderDiscount(order.id);
    const removed = (clean.events ?? []).filter((e) => e.kind === 'discount_removed');
    expect(removed).toHaveLength(2);
    expect(removed[1]).toMatchObject({
      by: who.staffId,
      data: { kind: 'percent', percent: '5', reason_code: 'promo' },
    });
    expect(removed[1]?.data).not.toHaveProperty('line_id');
    // taking off what is not there records nothing
    const again = await commands.removeOrderDiscount(order.id);
    expect((again.events ?? []).filter((e) => e.kind === 'discount_removed')).toHaveLength(2);
  });

  it('a new price on a dish with a discount needs it given again (TM-2117): no PIN, refused', async () => {
    const { commands, order } = await tablet();
    const gringa = lineOf(order, GRINGA.id);
    await commands.discountLine(order.id, gringa, {
      kind: 'percent',
      percent: '10',
      reasonCode: 'x',
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    const err = await commands
      .replaceDish(order.id, gringa, { menuItemId: GRINGA.id, qty: 2 })
      .catch((e: unknown) => e);
    expect((err as PosError).code).toBe('line_discounted');
  });

  it('refuses a line that is not on the order', async () => {
    const { commands, order } = await tablet(['pos.sell', 'pos.discount']);
    const err = await commands
      .discountLine(order.id, id(999), { kind: 'courtesy', reasonCode: 'x' })
      .catch((e: unknown) => e);
    expect((err as PosError).code).toBe('not_found');
  });

  it('refuses a dish that was voided', async () => {
    const { commands, order } = await tablet(['pos.sell', 'pos.discount', 'pos.void']);
    const agua = lineOf(order, AGUA.id);
    await commands.sendOrder(order.id);
    await commands.voidDish(order.id, agua, {
      reasonCode: 'x',
      note: null,
      wasPrepared: false,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    const err = await commands
      .discountLine(order.id, agua, { kind: 'courtesy', reasonCode: 'x' })
      .catch((e: unknown) => e);
    expect((err as PosError).code).toBe('line_voided');
  });

  it('a new discount is newer than the clock it replaces, and the proof signs that instant', async () => {
    const { db, commands, order, who } = await tablet();
    const gringa = lineOf(order, GRINGA.id);
    // Another tablet, with a clock minutes ahead, took a discount off this dish.
    const future = '2026-12-14T19:00:00.000Z';
    const stored = (await readOrder(db, order.id)) ?? order;
    const skewed = {
      ...stored,
      lines: (stored.lines ?? []).map((l) =>
        l.id === gringa ? { ...l, changed_at: { check: null, discount: future } } : l,
      ),
    };
    await db.batch([
      {
        sql: `UPDATE pos_order SET doc = ? WHERE id = ?`,
        params: [JSON.stringify(skewed), order.id],
      },
    ]);
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    const after = await commands.discountLine(order.id, gringa, {
      kind: 'percent',
      percent: '20',
      reasonCode: 'x',
      authorizer: { staffId: MANAGER, keys },
    });
    const line = after.lines?.find((l) => l.id === gringa);
    expect(Date.parse(line?.changed_at?.discount ?? '')).toBe(Date.parse(future) + 1);
    expect(line?.discount?.at).toBe(line?.changed_at?.discount);
    const message = discountAuthorizationMessage(
      MANAGER,
      who.deviceId,
      'line_discount',
      gringa,
      Date.parse(line?.discount?.at ?? ''),
      { kind: 'percent', percent: '20', reasonCode: 'x', note: null },
    );
    expect(line?.discount?.authorization_proof).toBe(await hmac(secret, message));
  });
});
