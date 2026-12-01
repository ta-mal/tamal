import { centavos, type MenuItem, type Order } from '@tamal/api-client';
import { device, open, play } from '@tamal/pos-documents/testing';
import { describe, expect, it } from 'vitest';
import type { LocalDb } from '../db/types';
import {
  fromServer,
  id,
  ITEMS,
  LOCATION,
  pullOf,
  readyStore,
  SETTINGS,
  snapshotOf,
  T0,
  testStore,
} from './fixtures.testing';
import { createLocalStore, q } from './index';

/** An order as another device made it and the server sends it. */
function serverOrder(folio: string, lines = 1): Order {
  const other = device(2, T0 - 60_000);
  let order = open(other, folio);
  for (let n = 0; n < lines; n += 1) {
    order = play(order, [{ what: 0, a: 2, b: 0, c: 0, wait: 1000 }], other);
  }
  return fromServer(order);
}

async function cursorOf(db: LocalDb): Promise<string | undefined> {
  const rows = await db.query(`SELECT value FROM local_state WHERE key = 'cursor'`);
  return rows[0] === undefined ? undefined : String(rows[0].value);
}

describe('a snapshot', () => {
  it('puts everything a device needs to sell on the device', async () => {
    const { local, db } = testStore();
    const order = serverOrder('A-0001', 2);
    await local.incoming.snapshot(snapshotOf({ open_orders: [order] }));

    const menu = await local.read(q.menu());
    expect(menu.items.map((item) => item.name)).toEqual([
      'Agua de jamaica',
      'Carnitas por kilo',
      'Cerveza',
      'Gringa',
      'Taco al pastor',
    ]);
    expect(menu.items.find((item) => item.id === id(3, 1))).toEqual(ITEMS[0]);
    expect(menu.categories.map((category) => category.name)).toEqual(['Tacos', 'Bebidas']);
    expect(menu.modifierGroups.map((group) => group.name)).toEqual(['Extras', 'Tortilla']);
    expect(menu.modifierGroups[1]?.options[1]?.price_delta).toBe(300);

    expect(await local.read(q.settings())).toEqual(SETTINGS);
    expect((await local.read(q.location()))?.receipt?.legal_name).toBe(
      'Taquería de prueba SA de CV',
    );
    const staff = await local.read(q.staff());
    expect(staff.map((person) => person.display_name)).toEqual(['Ana', 'Beto', 'Marisol']);
    expect(staff[0]?.pin?.iterations).toBe(100_000);
    expect(await local.read(q.stations())).toHaveLength(1);
    expect(await local.read(q.order(order.id))).toEqual(order);
    expect(await cursorOf(db)).toBe('10');
    const status = await local.read(q.status());
    expect(status.location?.id).toBe(LOCATION.id);
    expect(status.snapshotAt).toBe(new Date(T0).toISOString());
  });

  it('replaces the catalog whole: what the server no longer sends is gone', async () => {
    const { local } = await readyStore();
    const [taco, gringa] = ITEMS;
    if (!taco || !gringa) throw new Error('fixtures');
    await local.incoming.snapshot(
      snapshotOf({
        cursor: '20',
        menu_items: [{ ...taco, price: centavos(3000), version: 2 }, gringa],
      }),
    );
    const { items } = await local.read(q.menu());
    expect(items.map((item) => [item.name, item.price])).toEqual([
      ['Gringa', 6500],
      ['Taco al pastor', 3000],
    ]);
  });

  it('is one transaction: a snapshot that cannot be saved leaves the old one whole', async () => {
    const { local, db } = await readyStore();
    const broken = { ...ITEMS[0], id: id(3, 99), price: 28.5 } as unknown as MenuItem;
    await expect(
      local.incoming.snapshot(snapshotOf({ cursor: '99', menu_items: [broken] })),
    ).rejects.toThrow();
    expect((await local.read(q.menu())).items).toHaveLength(5);
    expect(await cursorOf(db)).toBe('10');
  });

  it('writes nothing for an order that did not change', async () => {
    const order = serverOrder('A-0001');
    const { local, db } = await readyStore(snapshotOf({ open_orders: [order] }));
    const seen: string[][] = [];
    local.subscribe((changed) => seen.push([...changed]));
    await local.incoming.snapshot(snapshotOf({ open_orders: [fromServer(order)] }));
    expect(seen.flat()).not.toContain(`order:${order.id}`);
    expect(await db.query(`SELECT local_rev FROM pos_order`)).toEqual([{ local_rev: 0 }]);
  });

  it('removes an open order the server no longer has open, and keeps what is closed', async () => {
    const stillOpen = serverOrder('A-0001');
    const closedElsewhere = serverOrder('A-0002');
    const { local } = await readyStore(snapshotOf({ open_orders: [stillOpen, closedElsewhere] }));
    // A closed order the device learned of by a pull.
    const closed = fromServer({
      ...serverOrder('A-0003', 0),
      status: 'closed' as const,
      closed_at: new Date(T0).toISOString(),
    });
    await local.incoming.pull(pullOf('11', { orders: [closed] }));

    // The device was away; the cursor was too old; a new snapshot no longer has A-0002.
    await local.incoming.snapshot(snapshotOf({ cursor: '50', open_orders: [stillOpen] }));
    expect((await local.read(q.openOrders())).map((order) => order.folio)).toEqual(['A-0001']);
    expect(await local.read(q.order(closedElsewhere.id))).toBeNull();
    expect((await local.read(q.order(closed.id)))?.status).toBe('closed');
  });

  it('never drops an order with changes that were not sent, even if the server closed it', async () => {
    const order = serverOrder('A-0001');
    const { local } = await readyStore(snapshotOf({ open_orders: [order] }));
    const pos = local.actingAs(id(7, 1));
    await pos.addLine(order.id, { menuItemId: id(3, 3) });

    await local.incoming.snapshot(snapshotOf({ cursor: '50', open_orders: [] }));
    const kept = await local.read(q.order(order.id));
    expect(kept?.lines).toHaveLength(2);
    expect((await local.read(q.outbox())).count).toBe(1);
  });

  it('refuses the snapshot of another location while changes of this one are waiting', async () => {
    const { local } = await readyStore();
    const pos = local.actingAs(id(7, 1));
    const order = await pos.openOrder({ channel: 'counter' });
    const elsewhere = snapshotOf({
      cursor: '1',
      location: { ...LOCATION, id: id(1, 2), name: 'Norte' },
      menu_items: [],
    });
    await expect(local.incoming.snapshot(elsewhere)).rejects.toMatchObject({
      code: 'device_not_ready',
    });
    expect((await local.read(q.status())).location?.name).toBe('Centro');

    // Once the server confirmed everything, the device can move: nothing of the first stays.
    const batch = await local.outbox.next();
    await local.outbox.settle(
      batch.sent,
      batch.sent.map((sent) => ({ ...sent, outcome: 'applied' as const })),
    );
    await local.incoming.snapshot(elsewhere);
    expect((await local.read(q.status())).location?.name).toBe('Norte');
    expect(await local.read(q.order(order.id))).toBeNull();
    expect((await local.read(q.menu())).items).toEqual([]);
  });
});

describe('a page of a pull', () => {
  it('upserts and deletes catalog rows, and moves the cursor with them', async () => {
    const { local, db } = await readyStore();
    const [taco] = ITEMS;
    if (!taco) throw new Error('fixtures');
    await local.incoming.pull(
      pullOf('11', {
        menu_items: {
          upserts: [{ ...taco, price: centavos(3200), version: 2 }],
          deleted_ids: [id(3, 5)],
        },
        tables: { deleted_ids: [id(2, 3)] },
        settings: { ...SETTINGS, min_app_version: '0.2.0' },
      }),
    );
    const { items } = await local.read(q.menu());
    expect(items.find((item) => item.id === taco.id)?.price).toBe(3200);
    expect(items.map((item) => item.name)).not.toContain('Cerveza');
    expect((await local.read(q.floor())).areas.map((area) => area.tables.length)).toEqual([2, 0]);
    expect((await local.read(q.settings()))?.min_app_version).toBe('0.2.0');
    expect(await cursorOf(db)).toBe('11');
  });

  it("brings another device's order, and its later version replaces the first", async () => {
    const { local } = await readyStore();
    const first = serverOrder('A-0007', 1);
    await local.incoming.pull(pullOf('11', { orders: [first] }));
    expect((await local.read(q.order(first.id)))?.lines).toHaveLength(1);

    const later = fromServer(
      play(first, [{ what: 0, a: 1, b: 0, c: 0, wait: 5000 }], device(2, T0)),
    );
    await local.incoming.pull(pullOf('12', { orders: [later] }));
    expect(await local.read(q.order(first.id))).toEqual(later);
    expect((await local.read(q.outbox())).count).toBe(0);
  });

  it('is one transaction with its cursor: a page that fails changes nothing', async () => {
    const { local, db } = await readyStore();
    const good = serverOrder('A-0001');
    const bad = { ...serverOrder('A-0002'), totals: { ...good.totals, total: 10.5 } };
    await expect(
      local.incoming.pull(pullOf('11', { orders: [good, bad as unknown as Order] })),
    ).rejects.toThrow();
    expect(await local.read(q.order(good.id))).toBeNull();
    expect(await cursorOf(db)).toBe('10');
  });

  it('can be applied twice: the second time changes nothing', async () => {
    const { local, db } = await readyStore();
    const page = pullOf('11', { orders: [serverOrder('A-0001', 2)] });
    await local.incoming.pull(page);
    const before = await db.query(`SELECT * FROM pos_order`);
    const writes = db.statements.writes;
    const report = await local.incoming.pull(fromServer(page));
    expect(report.orders).toBe(0);
    expect(db.statements.writes).toBe(writes);
    expect(await db.query(`SELECT * FROM pos_order`)).toEqual(before);
  });

  it('does not touch the disk when the server has nothing new', async () => {
    const { local, db } = await readyStore();
    const writes = db.statements.writes;
    const told: unknown[] = [];
    local.subscribe((changed) => told.push(changed));
    await local.incoming.pull(pullOf('10'));
    await local.incoming.pull(pullOf('10'));
    expect(db.statements.writes).toBe(writes);
    expect(told).toEqual([]);
  });

  it('keeps the last version when one page names an order twice', async () => {
    const { local } = await readyStore();
    const first = serverOrder('A-0001', 1);
    const second = fromServer(play(first, [{ what: 0, a: 1, b: 0, c: 0, wait: 9 }], device(2, T0)));
    await local.incoming.pull(pullOf('11', { orders: [first, second] }));
    expect((await local.read(q.order(first.id)))?.lines).toHaveLength(2);
  });

  it('ignores a page that asks for a reset: its cursor is not kept', async () => {
    const { local, db } = await readyStore();
    await local.incoming.pull({ ...pullOf('999'), reset_required: true });
    expect(await cursorOf(db)).toBe('10');
  });

  it('survives being reopened: what a page saved is there for a new connection', async () => {
    const { local, db } = await readyStore();
    await local.incoming.pull(pullOf('11', { orders: [serverOrder('A-0001')] }));
    // The app is closed and opened again: a new store on the same database.
    const again = createLocalStore({ open: () => Promise.resolve(db) });
    expect((await again.read(q.openOrders())).map((order) => order.folio)).toEqual(['A-0001']);
    expect(await again.incoming.cursor()).toBe('11');
    expect((await again.read(q.menu())).items).toHaveLength(5);
  });
});
