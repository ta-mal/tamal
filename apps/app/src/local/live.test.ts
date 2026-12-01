import type { Order } from '@tamal/api-client';
import { addLine } from '@tamal/pos-documents';
import { DEVICES } from '@tamal/pos-documents/testing';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it } from 'vitest';
import {
  fromServer,
  id,
  ITEMS,
  pullOf,
  readyStore,
  STAFF,
  T0,
  TABLES,
  type TestStore,
} from './fixtures.testing';
import { type Floor, type LocalStore, type Menu, q, type Query } from './index';
import { connectLocalQueries, localQuery } from './react';

/**
 * The read layer, live: what `useLocal` does, without React. An observer per question, as a
 * mounted component would have, on the app's own query client.
 */

const [ANA, BETO] = STAFF;
const AGUA = id(3, 3);
const GRINGA = id(3, 2);

interface Watching<T> {
  /** Every value the screen was given, in order. */
  seen: T[];
  latest: () => T;
  stop: () => void;
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

function client(local: LocalStore): QueryClient {
  const queryClient = new QueryClient();
  stops.push(connectLocalQueries(local, queryClient), () => {
    queryClient.clear();
  });
  return queryClient;
}

function watch<T>(queryClient: QueryClient, local: LocalStore, query: Query<T>): Watching<T> {
  const seen: T[] = [];
  const observer = new QueryObserver(queryClient, localQuery(local, query));
  const stop = observer.subscribe((result) => {
    if (result.data !== undefined && result.data !== seen.at(-1)) seen.push(result.data);
  });
  stops.push(stop);
  return {
    seen,
    latest: () => {
      const last = seen.at(-1);
      if (last === undefined) throw new Error('The query gave nothing yet.');
      return last;
    },
    stop,
  };
}

/** Lets the reads that a change started finish. */
async function settled(queryClient: QueryClient): Promise<void> {
  for (let round = 0; round < 50; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (queryClient.isFetching() === 0) return;
  }
  throw new Error('The queries never settled.');
}

async function twoOrders(): Promise<TestStore & { a: Order; b: Order }> {
  const store = await readyStore();
  const pos = store.local.actingAs(ANA);
  const a = await pos.openOrder({ channel: 'dine_in', tableId: TABLES[0].id });
  const b = await pos.openOrder({ channel: 'dine_in', tableId: TABLES[1].id });
  return { ...store, a, b };
}

describe('a live query', () => {
  it('gives the screen the new order when a command changes it', async () => {
    const { local, a } = await twoOrders();
    const queryClient = client(local);
    const order = watch(queryClient, local, q.order(a.id));
    await settled(queryClient);
    expect(order.latest()?.lines).toEqual([]);

    await local.actingAs(ANA).addLine(a.id, { menuItemId: AGUA });
    await settled(queryClient);
    expect(order.seen).toHaveLength(2);
    expect(order.latest()?.lines?.map((line) => line.name)).toEqual(['Agua de jamaica']);
    expect(order.latest()?.totals.total).toBe(3000);
  });

  it("changes the floor when a pull brings another device's order", async () => {
    const { local, a } = await twoOrders();
    const queryClient = client(local);
    const floor = watch<Floor>(queryClient, local, q.floor());
    await settled(queryClient);
    const tableOf = (label: string) =>
      floor
        .latest()
        .areas.flatMap((area) => area.tables)
        .find((each) => each.table.label === label);
    expect(tableOf('Terraza ñ')?.orders).toEqual([]);

    // Another waiter opened the terrace table on a phone; the server sends it in a pull.
    const theirs: Order = fromServer({
      ...a,
      id: id(9, 77),
      folio: 'C-0001',
      table_id: TABLES[2].id,
      table_label: TABLES[2].label,
      opened_by: BETO,
      assigned_to: BETO,
      device_id: DEVICES[1],
    });
    await local.incoming.pull(pullOf('11', { orders: [theirs] }));
    await settled(queryClient);
    expect(tableOf('Terraza ñ')?.orders.map((order) => order.folio)).toEqual(['C-0001']);

    // They add a dish: the amount on the table changes with the next pull.
    const item = ITEMS[1];
    if (!item) throw new Error('fixtures');
    const more = fromServer(
      addLine(theirs, { item }, { by: BETO, deviceId: DEVICES[1], now: T0 + 1000 }),
    );
    await local.incoming.pull(pullOf('12', { orders: [more] }));
    await settled(queryClient);
    expect(tableOf('Terraza ñ')?.orders[0]?.totals.total).toBe(6500);
    // And when they close it, the table is free again.
    await local.incoming.pull(
      pullOf('13', {
        orders: [fromServer({ ...more, status: 'closed', closed_at: new Date(T0).toISOString() })],
      }),
    );
    await settled(queryClient);
    expect(tableOf('Terraza ñ')?.orders).toEqual([]);
  });

  it('reads again only what the change touched, not the whole database', async () => {
    const { local, db, a, b } = await twoOrders();
    const queryClient = client(local);
    const orderA = watch(queryClient, local, q.order(a.id));
    const orderB = watch(queryClient, local, q.order(b.id));
    const menu = watch<Menu>(queryClient, local, q.menu());
    const staff = watch(queryClient, local, q.staff());
    const floor = watch<Floor>(queryClient, local, q.floor());
    const outbox = watch(queryClient, local, q.outbox());
    await settled(queryClient);
    const before = {
      a: orderA.latest(),
      b: orderB.latest(),
      menu: menu.latest(),
      staff: staff.latest(),
      floor: floor.latest(),
    };

    const readsBefore = db.statements.reads;
    await local.actingAs(ANA).addLine(a.id, { menuItemId: GRINGA });
    await settled(queryClient);

    // The command read the order, the dish and its modifier group (3). The screens then read
    // the one order (1), the floor (areas, tables, open orders: 3) and the outbox count (1).
    expect(db.statements.reads - readsBefore).toBe(3 + 5);
    expect(orderA.latest()).not.toBe(before.a);
    // The other order, the menu and the staff were not read, and are the very same objects.
    expect(orderB.latest()).toBe(before.b);
    expect(menu.latest()).toBe(before.menu);
    expect(staff.latest()).toBe(before.staff);
    expect(outbox.latest().count).toBe(2);

    // On the floor, only what changed is new: the other table's order kept its identity, so
    // a list of forty tables redraws one.
    const tables = (value: Floor) => value.areas.flatMap((area) => area.tables);
    expect(floor.latest()).not.toBe(before.floor);
    expect(tables(floor.latest())[0]?.orders[0]).not.toBe(tables(before.floor)[0]?.orders[0]);
    expect(tables(floor.latest())[1]).toBe(tables(before.floor)[1]);
    expect(floor.latest().areas[1]).toBe(before.floor.areas[1]);
  });

  it('follows a price change that a pull brings', async () => {
    const { local } = await twoOrders();
    const queryClient = client(local);
    const menu = watch<Menu>(queryClient, local, q.menu());
    await settled(queryClient);
    const price = () => menu.latest().items.find((item) => item.id === AGUA)?.price;
    expect(price()).toBe(3000);
    const agua = ITEMS[2];
    if (!agua) throw new Error('fixtures');
    await local.incoming.pull(
      pullOf('11', { menu_items: { upserts: [{ ...agua, price: 3500 as never, version: 2 }] } }),
    );
    await settled(queryClient);
    expect(price()).toBe(3500);
  });

  it('is not disturbed by a pull that brought nothing', async () => {
    const { local, db } = await twoOrders();
    const queryClient = client(local);
    const floor = watch<Floor>(queryClient, local, q.floor());
    await settled(queryClient);
    const reads = db.statements.reads;
    await local.incoming.pull(pullOf('10'));
    await local.incoming.pull(pullOf('10'));
    await settled(queryClient);
    expect(floor.seen).toHaveLength(1);
    // Each pull looked at the cursor once; no screen read anything.
    expect(db.statements.reads - reads).toBe(2);
  });

  it('gives back what a screen cannot change by accident', async () => {
    const { local, a } = await twoOrders();
    const queryClient = client(local);
    const order = watch(queryClient, local, q.order(a.id));
    const menu = watch<Menu>(queryClient, local, q.menu());
    await settled(queryClient);
    const held = (): Order => {
      const value = order.latest();
      if (value === null) throw new Error('The order is on the device.');
      return value;
    };
    expect(() => {
      held().status = 'closed';
    }).toThrow(TypeError);
    expect(() => {
      menu.latest().items.pop();
    }).toThrow(TypeError);
    // Also after a change, where part of the value is new and part is kept.
    await local.actingAs(ANA).addLine(a.id, { menuItemId: AGUA });
    await settled(queryClient);
    expect(() => {
      held().lines?.pop();
    }).toThrow(TypeError);
    expect(Object.isFrozen(order.latest()?.totals)).toBe(true);
  });

  it('works with no network at all: reading the device never waits for one', async () => {
    const { local, a } = await twoOrders();
    const queryClient = client(local);
    const { onlineManager } = await import('@tanstack/react-query');
    onlineManager.setOnline(false);
    try {
      const order = watch(queryClient, local, q.order(a.id));
      await settled(queryClient);
      expect(order.latest()?.id).toBe(a.id);
      await local.actingAs(ANA).addLine(a.id, { menuItemId: AGUA });
      await settled(queryClient);
      expect(order.latest()?.lines).toHaveLength(1);
    } finally {
      onlineManager.setOnline(true);
    }
  });
});
