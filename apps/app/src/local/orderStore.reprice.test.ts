import type { Centavos, MenuItem, Order, OrderLine, Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applyPull, applySnapshot } from './apply';
import { ANA, BEBIDAS, id, item, LOCATION_ID, pullOf, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { priceNotices } from './priceNotices';
import { readOrder } from './queries';

/**
 * TM-2129 (waiter loop r123): the owner changes a dish's price while a waiter's line of it is
 * unsent. The line takes the menu's price when the tablet pulls the new menu and again at
 * Enviar; a sent line never changes; two unsent lines that become the same dish are one; the
 * screen is told once per dish.
 */
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const TABLE = id(401);
const BARRA: Station = {
  id: id(701),
  name: 'Barra',
  kind: 'bar',
  location_id: LOCATION_ID,
  version: 1,
};
const BEER = item(220, 'Cerveza Corona', 4500, {
  category_id: BEBIDAS.id,
  kind: 'drink',
  station_id: BARRA.id,
});
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ stations: [BARRA], menu_items: [BEER], staff: [ANA] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const tick = () => (clock += 1000);
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    tick,
    () => driver,
  );
  const other = createOrderCommands(
    () => Promise.resolve(db),
    { ...WHO, deviceId: id(901) },
    tick,
    () => driver,
  );
  /** The owner's new price reaches this tablet's menu (a pull page). */
  const owner = (price: number, rename: Partial<MenuItem> = {}) =>
    applyPull(
      db,
      pullOf('11', {
        menu_items: { upserts: [{ ...BEER, price: price as Centavos, ...rename }] },
      }),
    );
  return { db, commands, other, owner };
}

const live = (order: Order | null): OrderLine[] =>
  (order?.lines ?? []).filter((l) => l.void == null && l.superseded_by == null);
const beer = (orderId: string | null, merge = true) =>
  [
    { orderId, tableId: orderId === null ? TABLE : null },
    { menuItemId: BEER.id },
    { merge },
  ] as const;

describe('an unsent line takes the menu price a pull brings (TM-2129)', () => {
  it.each([
    ['rise', 5500],
    ['drop', 3500],
  ])('a %s reprices the unsent line, keeps its count and is told once', async (_, price) => {
    const { db, commands, owner } = await tablet();
    const first = await commands.addDish(...beer(null));
    await commands.addDish(...beer(first.id));
    await owner(price);

    expect(await commands.repriceUnsent()).toBe(1);

    const saved = await readOrder(db, first.id);
    const [line] = live(saved);
    expect(live(saved)).toHaveLength(1);
    expect(line).toMatchObject({ price, qty: '2', sent_at: null, created_by: ANA.id });
    expect(line?.replaces_line_id).not.toBeNull();
    expect(saved?.totals.total).toBe(2 * price);
    expect(priceNotices.take(first.id)).toEqual([
      { menuItemId: BEER.id, name: 'Cerveza Corona', price, lines: 1 },
    ]);
    expect(priceNotices.take(first.id)).toEqual([]);
    // Nothing left to change: a second run writes nothing.
    expect(await commands.repriceUnsent()).toBe(0);
  });

  it('a sent line keeps its price and id; only the unsent one moves', async () => {
    const { db, commands, owner } = await tablet();
    const first = await commands.addDish(...beer(null));
    await commands.sendOrder(first.id);
    const sent = live(await readOrder(db, first.id))[0];
    await commands.addDish(...beer(first.id));
    await owner(5500);

    await commands.repriceUnsent();

    const lines = live(await readOrder(db, first.id));
    expect(lines.find((l) => l.sent_at != null)).toEqual(sent);
    expect(lines.find((l) => l.sent_at == null)?.price).toBe(5500);
    expect((await readOrder(db, first.id))?.totals.total).toBe(4500 + 5500);
    priceNotices.take(first.id);
  });

  it('an unsent line at the old price joins the same dish at the new price', async () => {
    const { db, commands, owner } = await tablet();
    const first = await commands.addDish(...beer(null));
    await commands.addDish(...beer(first.id));
    await owner(5500);
    // A tap before the reprice ran: a line of its own at $55.00 beside "2 × $45.00".
    await commands.addDish(...beer(first.id));
    expect(live(await readOrder(db, first.id))).toHaveLength(2);

    await commands.repriceUnsent();

    const saved = await readOrder(db, first.id);
    expect(live(saved)).toHaveLength(1);
    expect(live(saved)[0]).toMatchObject({ price: 5500, qty: '3' });
    expect(saved?.totals.total).toBe(3 * 5500);
    // The old line went as a line nobody sent, never as a void a manager reads.
    const gone = saved?.lines?.filter((l) => l.void != null) ?? [];
    expect(gone.every((l) => l.void?.reason_code === 'not_sent' && l.sent_at == null)).toBe(true);
    expect(priceNotices.take(first.id)).toEqual([
      { menuItemId: BEER.id, name: 'Cerveza Corona', price: 5500, lines: 1 },
    ]);
  });

  it("another tablet's unsent line is left to that tablet", async () => {
    const { db, commands, other, owner } = await tablet();
    const theirs = await other.addDish(...beer(null));
    await owner(5500);

    expect(await commands.repriceUnsent()).toBe(0);
    expect(live(await readOrder(db, theirs.id))[0]?.price).toBe(4500);
  });
});

describe('an unsent line takes the menu name a pull brings (#2135)', () => {
  const NEW_NAME = { name: 'Cerveza Corona Extra', short_name: 'CORONA EXTRA' };

  it('the unsent line follows the rename; the sent one keeps its name; nothing to tell', async () => {
    const { db, commands, owner } = await tablet();
    const first = await commands.addDish(...beer(null));
    await commands.sendOrder(first.id);
    const sent = live(await readOrder(db, first.id))[0];
    await commands.addDish(...beer(first.id));
    await owner(4500, NEW_NAME);

    expect(await commands.repriceUnsent()).toBe(1);

    const lines = live(await readOrder(db, first.id));
    expect(lines.find((l) => l.sent_at != null)).toEqual(sent);
    expect(lines.find((l) => l.sent_at == null)).toMatchObject({ ...NEW_NAME, price: 4500 });
    expect(priceNotices.take(first.id)).toEqual([]);
  });

  it('Enviar sends the unsent line under the new name', async () => {
    const { db, commands, owner } = await tablet();
    const first = await commands.addDish(...beer(null));
    await owner(4500, NEW_NAME); // the pull's reprice has not run

    await commands.sendOrder(first.id);

    expect(live(await readOrder(db, first.id))[0]).toMatchObject({
      ...NEW_NAME,
      sent_at: expect.any(String) as unknown,
    });
  });
});

describe('a reprice never gets in the way of an Enviar (TM-2129 review)', () => {
  const COCINA: Station = { ...BARRA, id: id(702), name: 'Cocina', kind: 'kitchen' };
  const TACO = item(221, 'Taco de prueba', 2500, { station_id: COCINA.id });
  const DEVICE_WHO = {
    staffId: 'device',
    deviceId: WHO.deviceId,
    folioPrefix: '',
    permissions: [],
  };

  /** A tablet with a kitchen and a bar, whose printer is `driver`; `device` runs the pull's reprice. */
  async function twoStations(driver: PrintDriver) {
    const memory = openTestDb();
    const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
    await migrate(db);
    await applySnapshot(
      db,
      snapshotOf({ stations: [COCINA, BARRA], menu_items: [TACO, BEER], staff: [ANA] }),
    );
    let clock = Date.parse('2026-12-13T18:00:00Z');
    const tick = () => (clock += 1000);
    const commands = createOrderCommands(
      () => Promise.resolve(db),
      WHO,
      tick,
      () => driver,
    );
    const device = createOrderCommands(
      () => Promise.resolve(db),
      DEVICE_WHO,
      tick,
      () => driver,
    );
    /** The owner's new price for both dishes, so whichever station prints second has one. */
    const owner = (price: number) =>
      applyPull(
        db,
        pullOf('12', {
          menu_items: {
            upserts: [
              { ...BEER, price: price as Centavos },
              { ...TACO, price: (price - 2000) as Centavos },
            ],
          },
        }),
      );
    return { db, commands, device, owner };
  }

  it('a new price while the kitchen ticket prints: the bar still gets the beer', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));
    let started: () => void = () => undefined;
    const atPrinter = new Promise<void>((done) => (started = done));
    let jobs = 0;
    const driver: PrintDriver = {
      print: async () => {
        jobs += 1;
        if (jobs === 1) {
          started();
          await gate;
        }
        return { ok: true };
      },
    };
    const { db, commands, device, owner } = await twoStations(driver);
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE },
      { menuItemId: TACO.id },
    );
    await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEER.id });

    const sending = commands.sendOrder(order.id);
    await atPrinter;
    await owner(5500);
    const repricing = device.repriceUnsent();
    // The reprice has listed the open orders and waits its turn on this one.
    await new Promise((done) => setTimeout(done, 50));
    release();
    const result = await sending;
    await repricing;

    expect(result.sent.map((s) => s.stationName).sort()).toEqual(['Barra', 'Cocina']);
    const lines = live(await readOrder(db, order.id));
    expect(lines.every((l) => l.sent_at != null)).toBe(true);
    priceNotices.take(order.id);
  });

  it('a ticket on paper but not saved: the pull leaves the order to the next Enviar', async () => {
    const trouble = { armed: false };
    const driver: PrintDriver = {
      print: () => {
        trouble.armed = true;
        return Promise.resolve({ ok: true });
      },
    };
    const { db, commands, device, owner } = await twoStations(driver);
    const real = db.query.bind(db);
    Object.defineProperty(db, 'query', {
      value: (...args: Parameters<typeof real>) => {
        if (trouble.armed) {
          trouble.armed = false;
          return Promise.reject(new Error('disk error'));
        }
        return real(...args);
      },
    });
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE },
      { menuItemId: BEER.id },
    );
    await expect(commands.sendOrder(order.id)).rejects.toThrow('disk error');
    await owner(5500);

    expect(await device.repriceUnsent()).toBe(0);

    const saved = await readOrder(db, order.id);
    // Nothing written under the tablet's own name: every event is a person's (contract 5.7).
    expect(saved?.events?.some((e) => e.by === 'device')).toBe(false);
    await commands.sendOrder(order.id);
    const sent = live(await readOrder(db, order.id));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.sent_at).not.toBeNull();
    priceNotices.take(order.id);
  });

  it('Enviar of some lines: the line picked goes at the new price; the one left stays', async () => {
    const { db, commands, owner } = await tablet();
    const first = await commands.addDish(...beer(null));
    const picked = live(await readOrder(db, first.id))[0]?.id ?? '';
    await owner(5500);
    // Rung after the change, by the same waiter: the same dish at the same price, not picked.
    await commands.addDish(...beer(first.id, false));

    const result = await commands.sendOrder(first.id, [picked]);

    expect(result.sent).toEqual([{ stationName: 'Barra', lines: 1 }]);
    const lines = live(await readOrder(db, first.id));
    expect(lines.map((l) => [l.price, l.qty, l.sent_at != null]).sort()).toEqual([
      [5500, '1', false],
      [5500, '1', true],
    ]);
    priceNotices.take(first.id);
  });
});

describe('Enviar sends unsent lines at the menu price (TM-2129)', () => {
  it.each([
    ['rise', 5500],
    ['drop', 3500],
  ])('a %s since the line was rung goes out at the new price', async (_, price) => {
    const { db, commands, owner } = await tablet();
    const first = await commands.addDish(...beer(null));
    await commands.addDish(...beer(first.id));
    await owner(price); // the pull's reprice has not run

    const result = await commands.sendOrder(first.id);

    expect(result.sent.map((s) => s.stationName)).toEqual(['Barra']);
    const saved = await readOrder(db, first.id);
    expect(live(saved)).toHaveLength(1);
    expect(live(saved)[0]).toMatchObject({ price, qty: '2' });
    expect(live(saved)[0]?.sent_at).not.toBeNull();
    expect(saved?.totals.total).toBe(2 * price);
    expect(priceNotices.take(first.id)).toHaveLength(1);
  });

  it('with the menu as it was, Enviar reads it once for the reprice, never dish by dish', async () => {
    const { db, commands } = await tablet();
    const first = await commands.addDish(...beer(null));
    await commands.addDish(...beer(first.id, false));
    await commands.addDish(...beer(first.id, false));
    const asked: string[] = [];
    const real = db.query.bind(db);
    Object.defineProperty(db, 'query', {
      value: (...args: Parameters<typeof real>) => {
        asked.push(args[0]);
        return real(...args);
      },
    });

    await commands.sendOrder(first.id);

    // A slow tablet pays for every read: three lines are one read, not one (or more) each.
    expect(asked.filter((sql) => /FROM menu_item WHERE id\b/.test(sql))).toHaveLength(1);
  });
});

describe('a dish not on the menu is never repriced (#1930 review)', () => {
  // The hidden item's own name and price are never the line's: the line keeps what was typed.
  const FUERA = item(290, 'Fuera de menú', 100, {
    category_id: BEBIDAS.id,
    station_id: BARRA.id,
    open_price: true,
    off_menu: true,
  });

  it('keeps its typed name and price, and the reprice reads no dish for it', async () => {
    const memory = openTestDb();
    const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
    await migrate(db);
    await applySnapshot(db, snapshotOf({ stations: [BARRA], menu_items: [FUERA], staff: [ANA] }));
    let clock = Date.parse('2026-12-13T18:00:00Z');
    const commands = createOrderCommands(
      () => Promise.resolve(db),
      WHO,
      () => (clock += 1000),
      () => driver,
    );
    const first = await commands.addDish(
      { orderId: null, tableId: TABLE },
      { menuItemId: FUERA.id, name: 'Pastel de la casa', unitPrice: 15000, stationId: BARRA.id },
      { merge: true },
    );
    const before = live(await readOrder(db, first.id));
    const asked: string[] = [];
    const real = db.query.bind(db);
    Object.defineProperty(db, 'query', {
      value: (...args: Parameters<typeof real>) => {
        asked.push(args[0]);
        return real(...args);
      },
    });

    expect(await commands.repriceUnsent()).toBe(0);

    expect(live(await readOrder(db, first.id))).toEqual(before);
    expect(before[0]).toMatchObject({ name: 'Pastel de la casa', price: 15000 });
    // Skipped on purpose, never rebuilt and refused for its missing name.
    expect(asked.filter((sql) => /FROM menu_item WHERE id\b/.test(sql))).toHaveLength(1);
  });
});
