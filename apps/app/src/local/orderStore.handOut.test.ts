import type { Order, Permission, PosStaff, Shift, Station } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { addOnOf, awaitingPickup, handedOutAtMs } from './handedOut';
import { kitchenTickets } from './kitchenDocs';
import { createOrderCommands, PosError } from './orderStore';
import { readClosedChecks, readKitchenOrders, readOrder } from './queries';

// #1817 "para-llevar-en-mesas": a take-out paid before pickup waits on Mesas until "Entregar"
// (one `picked_up`, no PIN); "+ Agregar" is a bill of its own, and the paid one is never reopened.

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
const CERVEZA = { ...AGUA, id: id(203), name: 'Cerveza Corona', station_id: BARRA.id };
const BETO: PosStaff = {
  ...ANA,
  id: id(302),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.kitchen'],
};
const NO_PRINTER: PrintDriver = {
  print: () => Promise.resolve({ ok: false, reason: 'no_printer' }),
};
const SHIFT: Shift = {
  id: id(800),
  location_id: LOCATION_ID,
  device_id: id(900),
  business_date: '2026-12-16',
  opened_at: T0,
  opened_by: BETO.id,
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA, BARRA],
      menu_items: [TACO, CERVEZA],
      staff: [ANA, BETO],
      open_shifts: [SHIFT],
    }),
  );
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const as = (staff: PosStaff, permissions: Permission[]) =>
    createOrderCommands(
      () => Promise.resolve(db),
      { staffId: staff.id, deviceId: id(900), folioPrefix: 'D', permissions },
      () => (clock += 1000),
      () => NO_PRINTER,
    );
  const cashier = as(BETO, ['pos.sell', 'pos.pay', 'pos.kitchen']);
  const now = () => clock + 1000;
  /** "Lucia": two tacos for pickup, sent to Cocina. */
  const takeout = async (): Promise<Order> => {
    const open = await cashier.addDish(
      { orderId: null, tableId: null, channel: 'takeout', name: 'Lucia' },
      { menuItemId: TACO.id, qty: 2 },
    );
    await cashier.sendOrder(open.id);
    return (await readOrder(db, open.id)) ?? open;
  };
  const payAll = (order: Order, method: 'card' | 'cash' = 'card') =>
    cashier.pay(order.id, {
      checkId: order.checks[0]?.id ?? '',
      method,
      amount: order.totals.due,
      tip: 0,
      ...(method === 'cash' ? { tendered: order.totals.due } : {}),
    });
  const listo = async (orderId: string) => {
    const [ticket] = kitchenTickets(
      await readKitchenOrders(db, now()),
      [COCINA, BARRA],
      COCINA.id,
      now(),
      new Map([[BETO.id, true]]),
    ).filter((t) => t.orderId === orderId);
    await cashier.markKitchenReady(orderId, COCINA.id, ticket?.lineIds ?? []);
  };
  return { db, cashier, as, takeout, payAll, listo, now };
}

const pickedUp = (order: Order | null) =>
  (order?.events ?? []).filter((event) => event.kind === 'picked_up');

describe('a take-out paid before pickup waits on Mesas until Entregar (#1817)', () => {
  it('paid while cooking: it waits; Entregar by a waiter is one picked_up, no PIN', async () => {
    const { db, as, takeout, payAll } = await tablet();
    const paid = await payAll(await takeout());
    expect(paid.status).toBe('closed');
    expect(awaitingPickup(paid)).toBe(true);

    const waiter = as(ANA, ['pos.sell']);
    await waiter.handOut([paid.id]);
    const after = await readOrder(db, paid.id);
    expect(pickedUp(after)).toHaveLength(1);
    expect(pickedUp(after)[0]).toMatchObject({ by: ANA.id, authorized_by: null, data: {} });
    expect(awaitingPickup(after ?? paid)).toBe(false);
    // The paid bill is never reopened: still closed, the same payments and close.
    expect(after?.status).toBe('closed');
    expect(after?.payments).toEqual(paid.payments);
    expect(after?.closed_at).toBe(paid.closed_at);
    expect(after?.reopen_count).toBe(paid.reopen_count);

    // A second tap (or another tablet's, already saved) adds nothing: the earliest stands.
    await waiter.handOut([paid.id]);
    const again = await readOrder(db, paid.id);
    expect(pickedUp(again)).toHaveLength(1);
    expect(handedOutAtMs(again ?? paid)).toBe(handedOutAtMs(after ?? paid));
  });

  it('a person who may not sell is refused on the tablet', async () => {
    const { as, takeout, payAll } = await tablet();
    const paid = await payAll(await takeout());
    await expect(as(ANA, ['pos.kitchen']).handOut([paid.id])).rejects.toBeInstanceOf(PosError);
  });

  it('an unpaid take-out keeps today’s behaviour: nothing to hand over', async () => {
    const { db, cashier, takeout } = await tablet();
    const open = await takeout();
    await expect(cashier.handOut([open.id])).rejects.toBeInstanceOf(PosError);
    expect(pickedUp(await readOrder(db, open.id))).toHaveLength(0);
  });

  it('paid when the kitchen already marked it Listo: handed over with the payment', async () => {
    const { takeout, payAll, listo } = await tablet();
    const open = await takeout();
    await listo(open.id);
    const paid = await payAll(open);
    expect(paid.status).toBe('closed');
    expect(pickedUp(paid)).toHaveLength(1);
    expect(awaitingPickup(paid)).toBe(false);
  });

  it('a take-out of drinks only (nothing for the kitchen) is handed over with the payment', async () => {
    const { cashier, payAll } = await tablet();
    const open = await cashier.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: CERVEZA.id },
    );
    await cashier.sendOrder(open.id);
    const paid = await payAll(open, 'cash');
    expect(awaitingPickup(paid)).toBe(false);
  });

  it('a take-out closed at $0.00 (#1854) goes as a paid one does: drinks only go with it', async () => {
    const { as } = await tablet();
    const manager = as(BETO, ['pos.sell', 'pos.pay', 'pos.discount']);
    const meal = { kind: 'percent', percent: '100', reasonCode: 'staff_meal' } as const;
    const drinks = await manager.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: CERVEZA.id },
    );
    await manager.sendOrder(drinks.id);
    await manager.discountOrder(drinks.id, meal);
    const gone = await manager.closeAtZero(drinks.id);
    expect(gone.status).toBe('closed');
    expect(pickedUp(gone)).toHaveLength(1);
    expect(awaitingPickup(gone)).toBe(false);

    const tacos = await manager.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: TACO.id },
    );
    await manager.sendOrder(tacos.id);
    await manager.discountOrder(tacos.id, meal);
    const cooking = await manager.closeAtZero(tacos.id);
    expect(pickedUp(cooking)).toHaveLength(0);
    expect(awaitingPickup(cooking)).toBe(true);
  });

  it('a cashier who may take payments but not sell leaves the hand-over to someone who may', async () => {
    const { db, cashier, as } = await tablet();
    const open = await cashier.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: CERVEZA.id },
    );
    await cashier.sendOrder(open.id);
    const sent = (await readOrder(db, open.id)) ?? open;
    const paid = await as(BETO, ['pos.pay']).pay(sent.id, {
      checkId: sent.checks[0]?.id ?? '',
      method: 'cash',
      amount: sent.totals.due,
      tip: 0,
      tendered: sent.totals.due,
    });
    expect(paid.status).toBe('closed');
    expect(pickedUp(paid)).toHaveLength(0);
    expect(awaitingPickup(paid)).toBe(true);
  });

  it('Entregar on a bag whose other bill is no longer paid hands over the paid one', async () => {
    const { db, cashier, takeout, payAll } = await tablet();
    const paid = await payAll(await takeout());
    const open = await takeout();
    await expect(cashier.handOut([open.id, paid.id])).resolves.toHaveLength(1);
    expect(pickedUp(await readOrder(db, paid.id))).toHaveLength(1);
    expect(pickedUp(await readOrder(db, open.id))).toHaveLength(0);
  });

  it('bags waiting on "Para llevar" never leave "Cuentas cerradas" short of checks', async () => {
    const { db, cashier, takeout, payAll, now } = await tablet();
    const drinks = await cashier.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: CERVEZA.id },
    );
    await cashier.sendOrder(drinks.id);
    const gone = await payAll(drinks, 'cash');
    expect(awaitingPickup(gone)).toBe(false);
    for (let n = 0; n < 30; n += 1) await payAll(await takeout());
    expect((await readClosedChecks(db, now())).map((order) => order.id)).toEqual([gone.id]);
  });

  it('an opened event whose instant does not read is not the first one', () => {
    const parent = id(990);
    const order = {
      id: id(991),
      events: [
        { id: id(1), kind: 'opened', at: 'not a time', data: { add_on_of: id(992) } },
        { id: id(2), kind: 'opened', at: T0, data: { add_on_of: parent } },
      ],
    } as unknown as Order;
    expect(addOnOf(order)).toBe(parent);
  });
});

describe('"+ Agregar" on a paid take-out (#1817)', () => {
  it('opens a separate bill under the same name, never touching the paid one, with no PIN', async () => {
    const { db, as, takeout, payAll } = await tablet();
    const paid = await payAll(await takeout());
    const before = await readOrder(db, paid.id);

    const waiter = as(ANA, ['pos.sell']);
    const extra = await waiter.addDish(
      { orderId: null, tableId: null, channel: 'takeout', name: 'Lucia', addOnOf: paid.id },
      { menuItemId: CERVEZA.id },
    );
    expect(extra.id).not.toBe(paid.id);
    expect(extra.folio).not.toBe(paid.folio);
    expect(extra.name).toBe('Lucia');
    expect(extra.status).toBe('open');
    expect(extra.totals.total).toBe(3000);
    expect(addOnOf(extra)).toBe(paid.id);
    expect(extra.events?.some((event) => event.authorized_by != null)).toBe(false);
    // The paid bill is exactly as it was: no reopen, no line, no event.
    expect(await readOrder(db, paid.id)).toEqual(before);
  });

  it('paid on its own it waits with its bill, and one Entregar hands both over', async () => {
    const { db, cashier, takeout, payAll } = await tablet();
    const paid = await payAll(await takeout(), 'card');
    const extra = await cashier.addDish(
      { orderId: null, tableId: null, channel: 'takeout', name: 'Lucia', addOnOf: paid.id },
      { menuItemId: CERVEZA.id },
    );
    await cashier.sendOrder(extra.id);
    const extraPaid = await payAll(extra, 'cash');
    // Drinks only, but it goes out with the bag: it waits instead of closing out.
    expect(awaitingPickup(extraPaid)).toBe(true);
    expect(extraPaid.payments?.[0]).toMatchObject({ method: 'cash', amount: 3000 });

    await cashier.handOut([paid.id, extra.id]);
    expect(awaitingPickup((await readOrder(db, paid.id)) ?? paid)).toBe(false);
    expect(awaitingPickup((await readOrder(db, extra.id)) ?? extra)).toBe(false);
    const total =
      ((await readOrder(db, paid.id))?.totals.paid ?? 0) +
      ((await readOrder(db, extra.id))?.totals.paid ?? 0);
    expect(total).toBe(5000 + 3000);
  });
});
