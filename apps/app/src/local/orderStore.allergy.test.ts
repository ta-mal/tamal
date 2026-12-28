import type { MenuItem, Order, Permission, PosStaff, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { checkedAllergies, type KitchenStaff } from '../modules/pos/order/allergy';
import { kitchenTickets } from './kitchenDocs';
import { createOrderCommands } from './orderStore';
import { readKitchenOrders, readKitchenStaff, readOrder } from './queries';

// #1547: a dish marked "Alergia" travels with its line to the Cocina screen, and the kitchen's
// "Revisado" is an order event (`allergy_checked`) the waiter's tablet reads.

const TABLE_ID = id(401);
const COCINA: Station = {
  id: id(710),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const MOLE: MenuItem = { ...PASTOR, station_id: COCINA.id, allergens: ['peanut', 'sesame'] };
const NO_PRINTER: PrintDriver = {
  print: () => Promise.resolve({ ok: false, reason: 'no_printer' }),
};

/** A cook as the server lists them: `pos.kitchen`, no `pos.sell`. */
const COOK: PosStaff = {
  ...ANA,
  id: id(302),
  display_name: 'Chuy',
  role: 'kitchen',
  permissions: ['pos.kitchen'],
};

async function tablet(staff: PosStaff[] = [ANA]) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ stations: [COCINA], menu_items: [MOLE], staff }));
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const as = (permissions: Permission[]) =>
    createOrderCommands(
      () => Promise.resolve(db),
      { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions },
      () => (clock += 1000),
      () => NO_PRINTER,
    );
  return { db, commands: as(['pos.sell', 'pos.kitchen']), as, now: () => clock + 1000 };
}

const ticketsOf = (
  orders: Order[],
  now: number,
  kitchen: KitchenStaff = new Map([[ANA.id, true]]),
) => kitchenTickets(orders, [COCINA], COCINA.id, now, kitchen);

describe('a dish marked Alergia (#1547)', () => {
  it('keeps its allergy on the line and shows it on the Cocina ticket', async () => {
    const { db, commands, now } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: MOLE.id, allergy: { allergens: ['sesame', 'peanut'], other: false } },
    );
    expect(order.lines?.[0]?.allergy).toEqual({ allergens: ['peanut', 'sesame'], other: false });
    await commands.sendOrder(order.id);

    const [ticket] = ticketsOf(await readKitchenOrders(db, now()), now());
    expect(ticket?.lines[0]?.allergy).toBe('Cacahuate, Ajonjolí');
    expect(ticket?.allergyLineIds).toEqual(ticket?.lineIds);
    expect(ticket?.allergyChecked).toBe(false);
  });

  it('a second tap of the same dish without the allergy is a line of its own', async () => {
    const { commands } = await tablet();
    const where = { orderId: null, tableId: TABLE_ID };
    let order = await commands.addDish(where, {
      menuItemId: MOLE.id,
      allergy: { allergens: ['peanut'], other: false },
    });
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: MOLE.id });
    const live = (order.lines ?? []).filter((l) => l.superseded_by == null);
    expect(live.map((l) => [l.qty, l.allergy ?? null])).toEqual([
      ['1', { allergens: ['peanut'], other: false }],
      ['1', null],
    ]);
  });

  it('"Revisado" adds allergy_checked naming the ticket\'s dishes with an allergy', async () => {
    const { db, commands, now } = await tablet();
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: MOLE.id, allergy: { allergens: [], other: true }, note: 'Fresa' },
    );
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: MOLE.id });
    await commands.sendOrder(order.id);
    const [ticket] = ticketsOf(await readKitchenOrders(db, now()), now());
    // #1775: "Otra" names what the note says in the bar, and the note is not repeated under it.
    expect(ticket?.lines.map((l) => l.allergy)).toEqual(['Fresa', null]);
    expect(ticket?.lines.map((l) => l.note)).toEqual([null, null]);

    await commands.markAllergyChecked(order.id, COCINA.id, ticket?.allergyLineIds ?? []);

    const saved = await readOrder(db, order.id);
    const checked = (saved?.events ?? []).filter((e) => e.kind === 'allergy_checked');
    expect(checked).toHaveLength(1);
    expect(checked[0]?.data).toEqual({
      station_id: COCINA.id,
      line_ids: ticket?.allergyLineIds,
    });
    const [after] = ticketsOf(await readKitchenOrders(db, now()), now());
    expect(after?.allergyChecked).toBe(true);
  });

  it('a person without pos.kitchen cannot mark it Revisado', async () => {
    const { db, commands, as } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: MOLE.id, allergy: { allergens: ['peanut'], other: false } },
    );
    await commands.sendOrder(order.id);
    const lineIds = (order.lines ?? []).map((l) => l.id);
    await expect(
      as(['pos.sell']).markAllergyChecked(order.id, COCINA.id, lineIds),
    ).rejects.toMatchObject({ code: 'kitchen_permission_missing' });
    const saved = await readOrder(db, order.id);
    expect((saved?.events ?? []).filter((e) => e.kind === 'allergy_checked')).toHaveLength(0);
  });

  it('Cocina and the order trust "Revisado" and "Listo" only from pos.kitchen (#1571)', async () => {
    // Ana's tablet claims pos.kitchen for her session (a modified app), but the staff list the
    // server sent says she holds only pos.sell: her events sync, and no screen counts them.
    const { db, commands, now } = await tablet([ANA, COOK]);
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: MOLE.id, allergy: { allergens: ['peanut'], other: false } },
    );
    await commands.sendOrder(order.id);
    const [ticket] = ticketsOf(await readKitchenOrders(db, now()), now());
    await commands.markAllergyChecked(order.id, COCINA.id, ticket?.allergyLineIds ?? []);
    await commands.markKitchenReady(order.id, COCINA.id, ticket?.lineIds ?? []);

    const kitchen = await readKitchenStaff(db);
    expect([...kitchen]).toEqual([
      [ANA.id, false],
      [COOK.id, true],
    ]);
    const [still] = ticketsOf(await readKitchenOrders(db, now()), now(), kitchen);
    expect(still?.key).toBe(ticket?.key);
    expect(still?.allergyChecked).toBe(false);
    // Had the server given her pos.kitchen, the same events would stand.
    const holder = new Map([[ANA.id, true]]);
    expect(ticketsOf(await readKitchenOrders(db, now()), now(), holder)).toEqual([]);

    // Once the list no longer has her (a cook who left, or moved): her "Listo" still clears
    // the ticket, so no done ticket comes back on Cocina; her "Revisado" no longer counts
    // (the safe side: the waiter sees the dish unchecked again).
    const gone = new Map([[COOK.id, true]]);
    expect(ticketsOf(await readKitchenOrders(db, now()), now(), gone)).toEqual([]);
    const saved = await readOrder(db, order.id);
    if (saved === null) throw new Error('The order was not saved.');
    expect(checkedAllergies(saved, gone)).toEqual(new Map());
    expect([...checkedAllergies(saved, holder).keys()]).toEqual(ticket?.allergyLineIds);
  });

  it('Cocina skips a "Revisado" and a "Listo" the server could not prove (#1575)', async () => {
    const { db, commands, now } = await tablet([ANA, COOK]);
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: MOLE.id, allergy: { allergens: ['peanut'], other: false } },
    );
    await commands.sendOrder(order.id);
    const [ticket] = ticketsOf(await readKitchenOrders(db, now()), now());
    await commands.markAllergyChecked(order.id, COCINA.id, ticket?.allergyLineIds ?? []);
    await commands.markKitchenReady(order.id, COCINA.id, ticket?.lineIds ?? []);
    const saved = await readOrder(db, order.id);
    if (saved === null) throw new Error('The order was not saved.');
    // On this tablet, before the server answers, its own events count: the ticket is gone.
    const holder = new Map([[ANA.id, true]]);
    expect(ticketsOf([saved], now(), holder)).toEqual([]);
    // The server's copy marks both: no PIN of hers stood behind them on the tablet that pushed
    // them (a modified app passing her id). The ticket is back on Cocina, unchecked.
    const kitchenKinds = new Set(['kitchen_ready', 'allergy_checked']);
    const events = (saved.events ?? []).map((e) =>
      kitchenKinds.has(e.kind) ? { ...e, unproven: true } : e,
    );
    const marked = { ...saved, events };
    const [back] = ticketsOf([marked], now(), holder);
    expect(back?.key).toBe(ticket?.key);
    expect(back?.allergyChecked).toBe(false);
    expect(checkedAllergies(marked, holder)).toEqual(new Map());
  });
});
