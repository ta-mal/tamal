import { centavos, type Order } from '@tamal/api-client';
import { device, open } from '@tamal/pos-documents/testing';
import { describe, expect, it } from 'vitest';
import {
  AREAS,
  FLOOR_TABLES,
  fromServer,
  id,
  ITEMS,
  nth,
  PEOPLE,
  pullOf,
  readyStore,
  snapshotOf,
  STAFF,
  T0,
  TABLES,
  testStore,
} from './fixtures.testing';
import { q } from './index';

const [ANA, BETO] = STAFF;

describe('the read layer', () => {
  it('answers before there is anything on the device', async () => {
    const { local } = testStore();
    expect(await local.read(q.status())).toEqual({
      location: null,
      snapshotAt: null,
      syncedAt: null,
      device: null,
    });
    expect(await local.read(q.menu())).toEqual({ categories: [], items: [], modifierGroups: [] });
    expect(await local.read(q.floor())).toEqual({ areas: [], elsewhere: [] });
    expect(await local.read(q.settings())).toBeNull();
    expect(await local.read(q.order(id(9, 1)))).toBeNull();
    expect(await local.read(q.deviceShift())).toBeNull();
    expect(await local.read(q.shiftCash(id(9, 1)))).toBeNull();
    expect(await local.read(q.outbox())).toEqual({
      count: 0,
      oldestSince: null,
      refused: 0,
      waiting: 0,
      oldestWaiting: null,
    });
  });

  it("gives the menu in the manager's order, without what was archived unless asked", async () => {
    const [taco, gringa, agua] = ITEMS;
    if (!taco || !gringa || !agua) throw new Error('fixtures');
    const { local } = await readyStore(
      snapshotOf({
        menu_items: [
          { ...agua, sort_order: 3 },
          { ...gringa, sort_order: 1 },
          { ...taco, sort_order: 2, is_active: false },
        ],
      }),
    );
    expect((await local.read(q.menu())).items.map((item) => item.name)).toEqual([
      'Gringa',
      'Agua de jamaica',
    ]);
    expect(
      (await local.read(q.menu({ includeInactive: true }))).items.map((item) => item.name),
    ).toEqual(['Gringa', 'Taco al pastor', 'Agua de jamaica']);
  });

  it('gives the people who may use the device, with what each may do', async () => {
    const { local } = await readyStore(
      snapshotOf({ staff: [...PEOPLE.slice(0, 2), { ...nth(PEOPLE, 2), is_active: false }] }),
    );
    const staff = await local.read(q.staff());
    expect(staff.map((person) => person.display_name)).toEqual(['Ana', 'Beto']);
    expect(staff[1]?.permissions).toContain('pos.shift');
    expect(await local.read(q.staff({ includeInactive: true }))).toHaveLength(3);
  });

  it('draws the floor: every table by area with its open orders, and the rest apart', async () => {
    const { local } = await readyStore();
    const pos = local.actingAs(ANA);
    const seated = await pos.openOrder({ channel: 'dine_in', tableId: TABLES[1].id });
    const toGo = await pos.openOrder({ channel: 'takeout' });
    const gone = await pos.openOrder({ channel: 'dine_in', tableId: TABLES[0].id });
    await pos.cancelOrder(gone.id, { reasonCode: 'customer_left' });

    const floor = await local.read(q.floor());
    expect(floor.areas.map((each) => each.area)).toEqual(AREAS);
    expect(
      floor.areas.map((each) =>
        each.tables.map(({ table, orders }) => [table.label, orders.map((order) => order.folio)]),
      ),
    ).toEqual([
      [
        ['Mesa 1', []],
        ['Mesa 2', [seated.folio]],
      ],
      [['Terraza ñ', []]],
    ]);
    expect(floor.areas[0]?.tables[0]?.table).toEqual(FLOOR_TABLES[0]);
    expect(floor.elsewhere.map((order) => order.id)).toEqual([toGo.id]);

    // A table the manager archived no longer shows; its open order is not lost from view.
    await local.incoming.pull(pullOf('11', { tables: { deleted_ids: [TABLES[1].id] } }));
    const after = await local.read(q.floor());
    expect(after.areas[0]?.tables.map((each) => each.table.label)).toEqual(['Mesa 1']);
    expect(after.elsewhere.map((order) => order.id).sort()).toEqual([seated.id, toGo.id].sort());
  });

  it('lists orders by status and business date, oldest first', async () => {
    const { local, clock } = await readyStore();
    const pos = local.actingAs(ANA);
    const first = await pos.openOrder({ channel: 'counter' });
    clock.now = T0 + 1000;
    const second = await pos.openOrder({ channel: 'counter' });
    await pos.cancelOrder(first.id, { reasonCode: 'test' });
    const yesterday: Order = fromServer({
      ...open(device(2, T0 - 86_400_000), 'C-0009'),
      status: 'closed',
      closed_at: new Date(T0 - 80_000_000).toISOString(),
    });
    await local.incoming.pull(pullOf('11', { orders: [yesterday] }));

    const folios = async (filter: Parameters<typeof q.orders>[0]) =>
      (await local.read(q.orders(filter))).map((order) => order.folio);
    expect(await folios({})).toEqual(['C-0009', 'B-0001', 'B-0002']);
    expect(await folios({ status: 'open' })).toEqual([second.folio]);
    expect(await folios({ businessDate: '2026-12-01' })).toEqual(['B-0001', 'B-0002']);
    expect(await folios({ businessDate: '2026-11-30', status: 'closed' })).toEqual(['C-0009']);
    expect((await local.read(q.openOrders())).map((order) => order.folio)).toEqual(['B-0002']);
  });

  it('knows the open shift of this device from the shifts of the others', async () => {
    const { local } = await readyStore();
    const theirs = fromServer({
      id: id(9, 50),
      location_id: id(1, 1),
      device_id: id(8, 3),
      business_date: '2026-12-01',
      opened_at: new Date(T0 - 5000).toISOString(),
      opened_by: BETO,
      opening_float: centavos(200000),
      status: 'open' as const,
      updated_at: new Date(T0 - 5000).toISOString(),
    });
    await local.incoming.pull(pullOf('11', { shifts: [theirs] }));
    expect(await local.read(q.deviceShift())).toBeNull();
    expect((await local.read(q.openShifts())).map((shift) => shift.id)).toEqual([theirs.id]);

    const mine = await local.actingAs(BETO).openShift({ openingFloat: centavos(1000) });
    expect((await local.read(q.deviceShift()))?.id).toBe(mine.id);
    expect(await local.read(q.openShifts())).toHaveLength(2);
    // A waiter's phone charges into the cashier's drawer by naming its shift.
    const pos = local.actingAs(ANA);
    const order = await pos.openOrder({ channel: 'counter' });
    await pos.addLine(order.id, { menuItemId: id(3, 3) });
    const paid = await pos.addPayment(order.id, {
      method: 'cash',
      amount: centavos(3000),
      shiftId: theirs.id,
    });
    expect(paid.payments?.[0]?.shift_id).toBe(theirs.id);
    expect((await local.read(q.shiftCash(theirs.id)))?.cashPayments).toBe(3000);
    expect((await local.read(q.shiftCash(mine.id)))?.cashPayments).toBe(0);
  });

  it('counts what is on the device, for the diagnostics screen', async () => {
    const { local } = await readyStore();
    await local.actingAs(ANA).openOrder({ channel: 'counter' });
    expect(await local.read(q.counts())).toEqual({
      menuItems: 5,
      tables: 3,
      staff: 3,
      openOrders: 1,
      orders: 1,
      shifts: 0,
      cashMovements: 0,
    });
  });
});

describe('housekeeping', () => {
  it('forgets closed documents older than two weeks, and nothing open or waiting', async () => {
    const { local, clock } = await readyStore();
    const day = 86_400_000;
    const old = (folio: string, more: Partial<Order>): Order =>
      fromServer({
        ...open(device(2, T0 - 20 * day), folio),
        business_date: '2026-11-11',
        ...more,
      });
    const closedAt = new Date(T0 - 20 * day).toISOString();
    const oldClosed = old('C-0001', { status: 'closed', closed_at: closedAt });
    const oldOpen = old('C-0002', {});
    const recent: Order = fromServer({
      ...open(device(2, T0 - 3 * day), 'C-0003'),
      business_date: '2026-11-28',
      status: 'closed',
      closed_at: new Date(T0 - 3 * day).toISOString(),
    });
    await local.incoming.pull(pullOf('11', { orders: [oldClosed, oldOpen, recent] }));
    // An old order this device changed and never managed to push.
    clock.now = T0 - 20 * day;
    const pos = local.actingAs(ANA);
    const unsent = await pos.openOrder({ channel: 'counter' });
    await pos.cancelOrder(unsent.id, { reasonCode: 'test' });
    clock.now = T0;

    const report = await local.prune();
    expect(report).toEqual({ before: '2026-11-17', orders: 1 });
    expect(await local.read(q.order(oldClosed.id))).toBeNull();
    expect((await local.read(q.orders())).map((order) => order.folio).sort()).toEqual([
      'B-0001',
      'C-0002',
      'C-0003',
    ]);
    expect((await local.read(q.outbox())).count).toBe(1);
    expect(await local.prune()).toEqual({ before: '2026-11-17', orders: 0 });
    expect((await local.check()).problems).toEqual([]);
  });
});
