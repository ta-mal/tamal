import type { Order, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { kitchenTickets } from './kitchenDocs';
import { createOrderCommands } from './orderStore';
import { readKitchenOrders, readSoldOutItems } from './queries';

// #1626: the server flags an order `sold_out_sent` when a dish reached the kitchen after it ran
// out. The Cocina ticket marks that dish while the menu still holds it agotado.

const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const TACO = { ...PASTOR, station_id: COCINA.id };
const OTHER = { ...AGUA, station_id: COCINA.id };
const NO_PRINTER: PrintDriver = {
  print: () => Promise.resolve({ ok: false, reason: 'no_printer' }),
};
const KITCHEN = new Map([[ANA.id, true]]);

async function menuDb(tacoAvailable: boolean) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA],
      menu_items: [{ ...TACO, is_available: tacoAvailable }, OTHER],
      staff: [ANA],
    }),
  );
  return db;
}

/** The taco (2) and the agua sent to Cocina while both were on the menu. */
async function sentOrder() {
  const db = await menuDb(true);
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions: ['pos.sell'] },
    () => (clock += 1000),
    () => NO_PRINTER,
  );
  let order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: TACO.id, qty: 2 },
  );
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: OTHER.id });
  await commands.sendOrder(order.id);
  const now = clock + 1000;
  const read = (await readKitchenOrders(db, now)).find((o) => o.id === order.id);
  if (read === undefined) throw new Error('no order on the kitchen screen');
  return { order: read, now };
}
const TACO_OUT: ReadonlySet<string> = new Set([TACO.id]);

const marks = (order: Order, soldOut: ReadonlySet<string>, now: number) =>
  kitchenTickets([order], [COCINA], COCINA.id, now, KITCHEN, new Set(), soldOut).flatMap((t) =>
    t.lines.map((l) => [l.name, l.soldOut] as const),
  );

describe('Cocina: a dish sent after it ran out (#1626)', () => {
  it('reads the dishes the menu holds agotado', async () => {
    expect([...(await readSoldOutItems(await menuDb(false)))]).toEqual([TACO.id]);
    expect([...(await readSoldOutItems(await menuDb(true)))]).toEqual([]);
  });

  it('the flagged order marks only the dish the menu holds agotado', async () => {
    const { order, now } = await sentOrder();
    const flagged: Order = { ...order, flags: ['sold_out_sent'] };
    expect(marks(flagged, TACO_OUT, now)).toEqual([
      ['Taco al pastor', true],
      ['Agua de horchata', false],
    ]);
  });

  // #1903 (proposed, recommended default "avisar-meseros"): a dish sent before it ran out and
  // not done yet cannot be made either: Cocina marks it with no server flag.
  it('without the server flag the dish not done yet is marked too (#1903)', async () => {
    const { order, now } = await sentOrder();
    expect(marks(order, TACO_OUT, now)).toEqual([
      ['Taco al pastor', true],
      ['Agua de horchata', false],
    ]);
  });

  it('a dish the cook already marked done is never marked (#1903)', async () => {
    const { order, now } = await sentOrder();
    const taco = (order.lines ?? []).find((l) => l.menu_item_id === TACO.id);
    const done = {
      id: id(8901),
      kind: 'kitchen_ready',
      at: new Date(now - 500).toISOString(),
      by: ANA.id,
      data: { station_id: COCINA.id, line_ids: [taco?.id ?? ''] },
    } as unknown as NonNullable<Order['events']>[number];
    const marked = { ...order, flags: ['sold_out_sent'], events: [...(order.events ?? []), done] };
    expect(marks(marked as Order, TACO_OUT, now)).toEqual([
      ['Taco al pastor', false],
      ['Agua de horchata', false],
    ]);
  });

  // #1903 round 1: Cocina reads the waiter's rule, so "Avisar al mesero" never says a tablet shows
  // a mark it does not: not on an order no longer open (Cocina lists closed ones for a day), nor
  // on a dish the waiter served with no "Listo".
  it('a closed order is never marked (#1903)', async () => {
    const { order, now } = await sentOrder();
    const closed: Order = { ...order, status: 'closed' };
    expect(marks(closed, TACO_OUT, now).map(([, out]) => out)).toEqual([false, false]);
  });

  it('a dish the waiter already served is never marked (#1903)', async () => {
    const { order, now } = await sentOrder();
    const taco = (order.lines ?? []).find((l) => l.menu_item_id === TACO.id);
    const served = {
      id: id(8902),
      kind: 'served',
      at: new Date(now - 500).toISOString(),
      by: ANA.id,
      data: { line_ids: [taco?.id ?? ''] },
    } as unknown as NonNullable<Order['events']>[number];
    const done: Order = { ...order, events: [...(order.events ?? []), served] };
    expect(marks(done, TACO_OUT, now)).toEqual([
      ['Taco al pastor', false],
      ['Agua de horchata', false],
    ]);
  });

  it('a dish back on the menu is not marked, flag or not', async () => {
    const { order, now } = await sentOrder();
    const flagged: Order = { ...order, flags: ['sold_out_sent'] };
    expect(marks(flagged, new Set(), now).map(([, out]) => out)).toEqual([false, false]);
  });
});
