import { centavos, type Permission } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, pullOf, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readCatalog, readFloor, readOrder } from './queries';

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const TABLE_ID = id(401);

async function tablet() {
  const memory = openTestDb();
  // The test engine lives in memory, which a real tablet's does not: say it is on a disk.
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf());
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
  );
  return { db, commands };
}

async function pending(db: Awaited<ReturnType<typeof tablet>>['db']) {
  return db.query(`SELECT order_id, rev FROM order_pending`);
}

describe('the first dish of an order with no table', () => {
  it('opens a takeout order by default and a quick sale (counter) when asked', async () => {
    const { db, commands } = await tablet();
    const takeout = await commands.addDish(
      { orderId: null, tableId: null },
      { menuItemId: PASTOR.id },
    );
    expect(takeout).toMatchObject({ channel: 'takeout', table_id: null, folio: 'A-0001' });
    const quick = await commands.addDish(
      { orderId: null, tableId: null, channel: 'counter' },
      { menuItemId: PASTOR.id },
    );
    expect(quick).toMatchObject({ channel: 'counter', table_id: null, folio: 'A-0002' });
    expect(await readOrder(db, quick.id)).toEqual(quick);
    const floor = await readFloor(db);
    expect(floor.elsewhere.map((order) => order.id)).toEqual(
      expect.arrayContaining([takeout.id, quick.id]),
    );
  });
});

describe('the first dish of a free table', () => {
  it('opens the order and saves the dish in one step, with its facts ready to push', async () => {
    const { db, commands } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: PASTOR.id },
    );
    expect(order).toMatchObject({
      folio: 'A-0001',
      table_id: TABLE_ID,
      table_label: '1',
      device_id: WHO.deviceId,
      location_id: LOCATION_ID,
    });
    expect(order.totals.total).toBe(2500);
    expect(await readOrder(db, order.id)).toEqual(order);
    expect(await pending(db)).toEqual([{ order_id: order.id, rev: 1 }]);
  });

  it('shows on the floor as the table’s open order', async () => {
    const { db, commands } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: PASTOR.id },
    );
    const floor = await readFloor(db);
    const table = floor.areas[0]?.tables.find((t) => t.table.id === TABLE_ID);
    expect(table?.orders.map((o) => o.id)).toEqual([order.id]);
  });

  it('gives the next folio to the next order, also after a new snapshot', async () => {
    const { db, commands } = await tablet();
    await commands.addDish({ orderId: null, tableId: TABLE_ID }, { menuItemId: PASTOR.id });
    await applySnapshot(db, snapshotOf());
    const second = await commands.addDish(
      { orderId: null, tableId: null },
      { menuItemId: PASTOR.id },
    );
    expect(second.folio).toBe('A-0002');
  });

  it('saves nothing when the dish is refused: no order, no folio taken', async () => {
    const { db, commands } = await tablet();
    await expect(
      commands.addDish({ orderId: null, tableId: TABLE_ID }, { menuItemId: id(999) }),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(await db.query(`SELECT id FROM pos_order WHERE table_id = ?`, [TABLE_ID])).toEqual([]);
    const next = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: PASTOR.id },
    );
    expect(next.folio).toBe('A-0001');
  });
});

describe('the guests said when opening a table', () => {
  it('saves them with the first dish of a table', async () => {
    const { db, commands } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID, guests: 6 },
      { menuItemId: PASTOR.id },
    );
    expect(order.guests).toBe(6);
    expect((await readOrder(db, order.id))?.guests).toBe(6);
  });

  it('drops them for takeout and a quick sale, which have no table', async () => {
    const { commands } = await tablet();
    const takeout = await commands.addDish(
      { orderId: null, tableId: null, guests: 6 },
      { menuItemId: PASTOR.id },
    );
    const quick = await commands.addDish(
      { orderId: null, tableId: null, channel: 'counter', guests: 6 },
      { menuItemId: PASTOR.id },
    );
    expect(takeout.guests).toBeNull();
    expect(quick.guests).toBeNull();
  });

  it('go onto the order another device opened first, when it had none', async () => {
    const { db, commands } = await tablet();
    const first = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: PASTOR.id },
    );
    expect(first.guests).toBeNull();
    const joined = await commands.addDish(
      { orderId: null, tableId: TABLE_ID, guests: 4 },
      { menuItemId: PASTOR.id },
    );
    expect(joined.id).toBe(first.id);
    expect(joined.guests).toBe(4);
    // The device clock ticks 1 s per call: the guests' clock is the instant of the joining tap.
    expect(joined.changed_at?.guests).toBe(joined.updated_at);
    expect(Date.parse(joined.changed_at?.guests ?? '')).toBeGreaterThan(
      Date.parse(first.updated_at),
    );
    expect((await readOrder(db, first.id))?.guests).toBe(4);
    // Queued to push: once for the opening, once more for the join.
    expect(await pending(db)).toEqual([{ order_id: first.id, rev: 2 }]);
  });

  it('put the guests clock at least one ms after the clock the order already has', async () => {
    const { db, commands } = await tablet();
    const first = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: PASTOR.id },
    );
    // Another tablet, whose clock ran ahead, cleared the guests: the order has a later clock.
    const ahead = '2030-01-01T00:00:00.000Z';
    const stored = { ...first, changed_at: { ...first.changed_at, guests: ahead } };
    await db.batch([
      {
        sql: `UPDATE pos_order SET doc = ? WHERE id = ?`,
        params: [JSON.stringify(stored), first.id],
      },
    ]);
    const joined = await commands.addDish(
      { orderId: null, tableId: TABLE_ID, guests: 4 },
      { menuItemId: PASTOR.id },
    );
    expect(joined.guests).toBe(4);
    expect(joined.changed_at?.guests).toBe('2030-01-01T00:00:00.001Z');
    expect((await readOrder(db, first.id))?.changed_at?.guests).toBe('2030-01-01T00:00:00.001Z');
  });

  it('never replace the guests an order already has', async () => {
    const { commands } = await tablet();
    const first = await commands.addDish(
      { orderId: null, tableId: TABLE_ID, guests: 2 },
      { menuItemId: PASTOR.id },
    );
    const joined = await commands.addDish(
      { orderId: null, tableId: TABLE_ID, guests: 5 },
      { menuItemId: PASTOR.id },
    );
    expect(joined.id).toBe(first.id);
    expect(joined.guests).toBe(2);
  });
});

describe('a database that only lives in memory', () => {
  it('sells nothing on it: the sale would vanish on reload', async () => {
    const { db } = await tablet();
    const memory = Object.create(db, { persistent: { value: false } }) as typeof db;
    expect(memory.persistent).toBe(false);
    const commands = createOrderCommands(() => Promise.resolve(memory), WHO);
    await expect(
      commands.addDish({ orderId: null, tableId: TABLE_ID }, { menuItemId: PASTOR.id }),
    ).rejects.toMatchObject({ code: 'not_saved' });
    expect(await db.query(`SELECT id FROM pos_order WHERE table_id = ?`, [TABLE_ID])).toEqual([]);
  });
});

describe('taps that arrive together', () => {
  it('counts every tap on a dish, none is lost', async () => {
    const { commands } = await tablet();
    const first = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: PASTOR.id },
      { merge: true },
    );
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        commands.addDish(
          { orderId: first.id, tableId: TABLE_ID },
          { menuItemId: PASTOR.id },
          { merge: true },
        ),
      ),
    );
    const last = results.at(-1);
    const counting = (last?.lines ?? []).filter((l) => l.superseded_by == null && l.void == null);
    expect(counting.map((l) => l.qty)).toEqual(['6']);
    expect(last?.totals.total).toBe(15000);
  });

  it('two first taps on a free table make one order', async () => {
    const { db, commands } = await tablet();
    await Promise.all([
      commands.addDish(
        { orderId: null, tableId: TABLE_ID },
        { menuItemId: PASTOR.id },
        { merge: true },
      ),
      commands.addDish(
        { orderId: null, tableId: TABLE_ID },
        { menuItemId: PASTOR.id },
        { merge: true },
      ),
    ]);
    expect(await db.query(`SELECT id FROM pos_order WHERE table_id = ?`, [TABLE_ID])).toHaveLength(
      1,
    );
  });
});

describe('what the device wrote and the server has not seen', () => {
  it('survives a new snapshot of the same location and a pull', async () => {
    const { db, commands } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: PASTOR.id },
    );
    await applySnapshot(db, snapshotOf());
    expect(await readOrder(db, order.id)).toEqual(order);
    // The server's older copy of the same order must not replace the device's newer one.
    await applyPull(
      db,
      pullOf('11', {
        orders: [{ ...order, lines: [], totals: { ...order.totals, total: centavos(0) } }],
      }),
    );
    expect(await readOrder(db, order.id)).toEqual(order);
  });

  it('survives a snapshot of another location too: a sale is never dropped (#143)', async () => {
    const { db, commands } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: PASTOR.id },
    );
    const other = snapshotOf();
    await applySnapshot(db, { ...other, location: { ...other.location, id: id(77) } });
    expect(await readOrder(db, order.id)).toEqual(order);
    expect(await pending(db)).toEqual([{ order_id: order.id, rev: 1 }]);
  });

  it('counts each change of the order in its pending revision', async () => {
    const { db, commands } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: PASTOR.id },
    );
    const line = order.lines?.[0];
    await commands.replaceDish(order.id, line?.id ?? '', { menuItemId: PASTOR.id, qty: 3 });
    expect(await pending(db)).toEqual([{ order_id: order.id, rev: 2 }]);
  });

  it('a change after the server refused a revision makes it go again', async () => {
    const { db, commands } = await tablet();
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: PASTOR.id },
    );
    await db.batch([{ sql: `UPDATE order_pending SET refused = 'invalid'` }]);
    const line = order.lines?.[0];
    await commands.replaceDish(order.id, line?.id ?? '', { menuItemId: PASTOR.id, qty: 2 });
    expect(await db.query(`SELECT rev, refused FROM order_pending`)).toEqual([
      { rev: 2, refused: null },
    ]);
  });
});

describe('the catalog for the order screen', () => {
  it('has whole dishes and their groups', async () => {
    const { db } = await tablet();
    const catalog = await readCatalog(db);
    expect(catalog.sections.map((s) => s.name)).toEqual(['Tacos', 'Bebidas']);
    expect(catalog.sections[0]?.items[0]).toMatchObject({ id: PASTOR.id, tax_rate: '0.16' });
  });
});
