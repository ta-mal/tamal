import type { Order, Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { kitchenTickets, minutesSince } from './kitchenDocs';
import { createOrderCommands } from './orderStore';
import { readKitchenOrders, readOrder } from './queries';

// The Cocina screen (TM-1407): the tickets a station was sent, and "Listo" as an order event.

const TABLE_ID = id(401);
const station = (n: number, name: string, kind: Station['kind']): Station => ({
  id: id(n),
  name,
  kind,
  location_id: LOCATION_ID,
  version: 1,
});
const COCINA = station(700, 'Cocina', 'kitchen');
const BARRA = station(701, 'Barra', 'bar');
const TACO = { ...PASTOR, station_id: COCINA.id };
const BEBIDA = { ...AGUA, station_id: BARRA.id };
const NO_PRINTER: PrintDriver = {
  print: () => Promise.resolve({ ok: false, reason: 'no_printer' }),
};

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ stations: [COCINA, BARRA], menu_items: [TACO, BEBIDA], staff: [ANA] }),
  );
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    {
      staffId: ANA.id,
      deviceId: id(900),
      folioPrefix: 'A',
      permissions: ['pos.sell', 'pos.kitchen'],
    },
    () => (clock += 1000),
    () => NO_PRINTER,
  );
  const now = () => clock + 1000;
  /** The same tablet as another person, holding `permissions` (a cook holds only `pos.kitchen`). */
  const as = (permissions: Permission[]) =>
    createOrderCommands(
      () => Promise.resolve(db),
      { staffId: id(399), deviceId: id(900), folioPrefix: 'A', permissions },
      () => (clock += 1000),
      () => NO_PRINTER,
    );
  return { db, commands, now, as };
}

const stations = [COCINA, BARRA];
/** Who holds `pos.kitchen` here: Ana and the cook `as` signs in (#1571). */
const KITCHEN = new Map([
  [ANA.id, true],
  [id(399), true],
]);
const names = (orders: Order[], stationId: string, now: number) =>
  kitchenTickets(orders, stations, stationId, now, KITCHEN).map((t) => t.lines.map((l) => l.name));

describe('the Cocina tickets', () => {
  it('lists what each station was sent, and "Listo" clears only that ticket', async () => {
    const { db, commands, now } = await tablet();
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id, qty: 2 },
    );
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
    await commands.sendOrder(order.id);

    let orders = await readKitchenOrders(db, now());
    expect(names(orders, COCINA.id, now())).toEqual([['Taco al pastor']]);
    expect(names(orders, BARRA.id, now())).toEqual([['Agua de horchata']]);
    const [ticket] = kitchenTickets(orders, stations, COCINA.id, now(), KITCHEN);
    expect(ticket?.lines[0]?.qty).toBe('2');

    await commands.markKitchenReady(order.id, COCINA.id, ticket?.lineIds ?? []);

    orders = await readKitchenOrders(db, now());
    expect(names(orders, COCINA.id, now())).toEqual([]);
    expect(names(orders, BARRA.id, now())).toEqual([['Agua de horchata']]);
    const saved = await readOrder(db, order.id);
    const ready = (saved?.events ?? []).filter((e) => e.kind === 'kitchen_ready');
    expect(ready).toHaveLength(1);
    expect(ready[0]?.data).toMatchObject({ station_id: COCINA.id, line_ids: ticket?.lineIds });
  });

  it('a cook (pos.kitchen alone) clears a ticket but sells nothing (TM-1441)', async () => {
    const { db, commands, now, as } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(order.id);
    const [ticket] = kitchenTickets(
      await readKitchenOrders(db, now()),
      stations,
      COCINA.id,
      now(),
      KITCHEN,
    );
    const cook = as(['pos.kitchen']);
    await expect(
      cook.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id }),
    ).rejects.toMatchObject({ code: 'sell_permission_missing' });
    await expect(cook.sendOrder(order.id)).rejects.toMatchObject({
      code: 'sell_permission_missing',
    });
    await cook.markKitchenReady(order.id, COCINA.id, ticket?.lineIds ?? []);
    const saved = await readOrder(db, order.id);
    expect((saved?.events ?? []).filter((e) => e.kind === 'kitchen_ready')).toHaveLength(1);
  });

  it('a person without pos.kitchen cannot clear a ticket, selling or not', async () => {
    const { db, commands, now, as } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(order.id);
    const [ticket] = kitchenTickets(
      await readKitchenOrders(db, now()),
      stations,
      COCINA.id,
      now(),
      KITCHEN,
    );
    await expect(
      as(['pos.sell']).markKitchenReady(order.id, COCINA.id, ticket?.lineIds ?? []),
    ).rejects.toMatchObject({ code: 'kitchen_permission_missing' });
    const saved = await readOrder(db, order.id);
    expect((saved?.events ?? []).filter((e) => e.kind === 'kitchen_ready')).toHaveLength(0);
  });

  it('a second send is its own ticket, an addition, newest last', async () => {
    const { db, commands, now } = await tablet();
    const first = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(first.id);
    await commands.addDish({ orderId: first.id, tableId: null }, { menuItemId: TACO.id, qty: 3 });
    await commands.sendOrder(first.id);

    const tickets = kitchenTickets(
      await readKitchenOrders(db, now()),
      stations,
      COCINA.id,
      now(),
      KITCHEN,
    );
    expect(tickets.map((t) => [t.lines[0]?.qty, t.addition])).toEqual([
      ['1', false],
      ['3', true],
    ]);
    await commands.markKitchenReady(first.id, COCINA.id, tickets[0]?.lineIds ?? []);
    const left = kitchenTickets(
      await readKitchenOrders(db, now()),
      stations,
      COCINA.id,
      now(),
      KITCHEN,
    );
    expect(left.map((t) => t.lines[0]?.qty)).toEqual(['3']);
  });

  it('a dish cancelled after it was sent stays on its ticket, struck out', async () => {
    const { db, commands, now } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(order.id);
    const sent = await readOrder(db, order.id);
    if (sent === null) throw new Error('the order is on the tablet');
    // The void as a pulled order carries it (a manager's PIN proof is not what is under test).
    const voided = {
      ...sent,
      lines: (sent.lines ?? []).map((l) => ({
        ...l,
        void: { at: l.created_at, by: ANA.id, reason_code: 'wrong_item', was_prepared: false },
      })),
    } as unknown as Order;
    const [ticket] = kitchenTickets([voided], stations, COCINA.id, now(), KITCHEN);
    expect(ticket?.lines.map((l) => l.voided)).toEqual([true]);
  });

  it('a cancelled order keeps its ticket with every dish under NO PREPARAR', async () => {
    const { db, commands, now } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(order.id);
    const sent = await readOrder(db, order.id);
    if (sent === null) throw new Error('the order is on the tablet');
    const cancelled = { ...sent, status: 'cancelled' } as Order;
    const [ticket] = kitchenTickets([cancelled], stations, COCINA.id, now(), KITCHEN);
    expect(ticket?.lines.map((l) => l.voided)).toEqual([true]);
  });

  it('drops a ticket sent more than half a day ago and counts minutes without going negative', async () => {
    const { db, commands, now } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(order.id);
    const orders = await readKitchenOrders(db, now());
    const later = now() + 13 * 3600_000;
    expect(kitchenTickets(orders, stations, COCINA.id, later, KITCHEN)).toEqual([]);
    const [ticket] = kitchenTickets(orders, stations, COCINA.id, now(), KITCHEN);
    expect(minutesSince(ticket?.sentAt ?? '', now() + 6 * 60_000)).toBe(6);
    expect(minutesSince(ticket?.sentAt ?? '', now() - 3600_000)).toBe(0);
  });
});
