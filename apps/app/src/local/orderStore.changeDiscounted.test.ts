import type { MenuItem, Permission, PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { discountAuthorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, GRINGA, id, snapshotOf } from './fixtures.testing';
import { createOrderCommands, PosError } from './orderStore';
import { readOrder } from './queries';

/**
 * TM-2117 (proposed, recommended default, waiter loop r120): Cambiar on a Gringa that has 20 %
 * off, Marisol's PIN. The same price keeps the discount with no PIN; two Gringas ask Marisol's PIN
 * once, in the same step, and the store makes one proof for the new line and its birth.
 */
const MARISOL = id(301);
const MARISOL_STAFF = {
  ...ANA,
  id: MARISOL,
  display_name: 'Marisol',
  role: 'manager',
  permissions: ['pos.sell', 'pos.discount', 'pos.void'],
} satisfies PosStaff;
const BETO = id(302);
const BETO_STAFF = {
  ...ANA,
  id: BETO,
  display_name: 'Beto',
  role: 'waiter',
  permissions: ['pos.sell'],
} satisfies PosStaff;
/** An open price whose floor is $200.00: under it a manager's PIN allows the price. */
const MERCADO = {
  ...GRINGA,
  id: id(212),
  name: 'Pesca del mercado',
  open_price: true,
  min_price: 20000,
} as MenuItem;
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

/** Ana's Gringa ($65.00) with 20 % Promoción that Marisol allowed: $52.00. */
async function discounted(permissions: Permission[] = ['pos.sell', 'pos.pay']) {
  const who = { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions };
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ menu_items: [GRINGA], staff: [ANA, MARISOL_STAFF, BETO_STAFF] }),
  );
  let clock = Date.parse('2026-12-29T19:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    who,
    () => (clock += 1000),
    () => driver,
  );
  const opened = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: GRINGA.id },
  );
  const lineId = opened.lines?.[0]?.id ?? '';
  const order = await commands.discountLine(opened.id, lineId, {
    kind: 'percent',
    percent: '20',
    reasonCode: 'promo',
    authorizer: { staffId: MARISOL, keys: proofKey() },
  });
  expect(order.totals).toMatchObject({ discount: 1300, total: 5200 });
  return { db, commands, order, lineId, who };
}

const counting = (order: { lines?: { void?: unknown; superseded_by?: string | null }[] }) =>
  (order.lines ?? []).filter((l) => l.void == null && l.superseded_by == null);

describe('Cambiar on a dish with a discount (TM-2117)', () => {
  it('the same price (a note) keeps the discount and asks no PIN', async () => {
    const { commands, order, lineId } = await discounted();
    const was = order.lines?.[0]?.discount;
    const after = await commands.replaceDish(order.id, lineId, {
      menuItemId: GRINGA.id,
      note: 'sin cebolla',
    });
    const [now] = counting(after);
    expect(now).toMatchObject({ note: 'sin cebolla', discount: was });
    expect(after.totals).toMatchObject({ discount: 1300, total: 5200 });
  });

  it("another price with Marisol's PIN: one proof for the new line, the key is forgotten", async () => {
    const { db, commands, order, lineId, who } = await discounted();
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    const after = await commands.replaceDish(order.id, lineId, {
      menuItemId: GRINGA.id,
      qty: 2,
      discountApproval: { staffId: MARISOL, keys },
    });
    const [now] = counting(after);
    const line = after.lines?.find((l) => l === now);
    const discount = line?.discount;
    expect(discount).toMatchObject({
      kind: 'percent',
      percent: '20',
      reason_code: 'promo',
      by: ANA.id,
      authorized_by: MARISOL,
    });
    const message = discountAuthorizationMessage(
      MARISOL,
      who.deviceId,
      'line_discount',
      line?.id ?? '',
      Date.parse(discount?.at ?? ''),
      { kind: 'percent', percent: '20', reasonCode: 'promo', note: null },
    );
    expect(discount?.authorization_proof).toBe(await hmac(secret, message));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    // 20 % of $130.00, one rounding; no discount_removed: one discount re-approved.
    expect(after.totals).toMatchObject({ discount: 2600, total: 10400 });
    expect((after.events ?? []).filter((e) => e.kind === 'discount_removed')).toEqual([]);
    expect((await readOrder(db, order.id))?.totals.total).toBe(10400);
  });

  it('another price with no PIN and no permission is refused and nothing is saved', async () => {
    const { db, commands, order, lineId } = await discounted();
    const err = await commands
      .replaceDish(order.id, lineId, { menuItemId: GRINGA.id, qty: 2 })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PosError);
    expect((err as PosError).code).toBe('line_discounted');
    expect((await readOrder(db, order.id))?.totals).toMatchObject({ discount: 1300, total: 5200 });
  });

  it('a person who may discount gives it again on their own name, no PIN', async () => {
    const { commands, order, lineId } = await discounted(['pos.sell', 'pos.discount']);
    const after = await commands.replaceDish(order.id, lineId, { menuItemId: GRINGA.id, qty: 2 });
    const [now] = counting(after);
    expect(after.lines?.find((l) => l === now)?.discount).toMatchObject({
      by: ANA.id,
      authorized_by: null,
      authorization_proof: null,
    });
    expect(after.totals).toMatchObject({ discount: 2600, total: 10400 });
  });

  it("one PIN for both: a price under the floor's PIN also proves the discount again", async () => {
    const who = { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions: ['pos.sell'] };
    const memory = openTestDb();
    const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
    await migrate(db);
    await applySnapshot(
      db,
      snapshotOf({ menu_items: [MERCADO], staff: [ANA, MARISOL_STAFF, BETO_STAFF] }),
    );
    let clock = Date.parse('2026-12-29T19:00:00Z');
    const commands = createOrderCommands(
      () => Promise.resolve(db),
      who as Parameters<typeof createOrderCommands>[1],
      () => (clock += 1000),
      () => driver,
    );
    const opened = await commands.addDish(
      { orderId: null, tableId: id(401) },
      { menuItemId: MERCADO.id, unitPrice: 30000 },
    );
    const lineId = opened.lines?.[0]?.id ?? '';
    await commands.discountLine(opened.id, lineId, {
      kind: 'percent',
      percent: '20',
      reasonCode: 'promo',
      authorizer: { staffId: MARISOL, keys: proofKey() },
    });
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    const after = await commands.replaceDish(opened.id, lineId, {
      menuItemId: MERCADO.id,
      unitPrice: 15000,
      priceApproval: { staffId: MARISOL, keys },
    });
    const [now] = counting(after);
    const line = after.lines?.find((l) => l === now);
    const discount = line?.discount;
    expect(line?.price_approval?.authorized_by).toBe(MARISOL);
    expect(discount).toMatchObject({ authorized_by: MARISOL, percent: '20' });
    const message = discountAuthorizationMessage(
      MARISOL,
      who.deviceId,
      'line_discount',
      line?.id ?? '',
      Date.parse(discount?.at ?? ''),
      { kind: 'percent', percent: '20', reasonCode: 'promo', note: null },
    );
    expect(discount?.authorization_proof).toBe(await hmac(secret, message));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('a person who may not allow a discount cannot be the one who allows it again', async () => {
    const { commands, order, lineId } = await discounted();
    const keys = proofKey();
    const err = await commands
      .replaceDish(order.id, lineId, {
        menuItemId: GRINGA.id,
        qty: 2,
        discountApproval: { staffId: BETO, keys },
      })
      .catch((e: unknown) => e);
    expect((err as PosError).code).toBe('authorization_needed');
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });
});
