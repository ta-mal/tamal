import { type Permission, type Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, AGUA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// #1261: every "Enviar" makes one round id and stamps it, with `sent_at`, on every line it sends.
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell'] as Permission[],
};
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
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };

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
    WHO,
    () => (clock += 1000),
    () => driver,
  );
  return { db, commands };
}

/** A one-time flag a test can wait on, so overlapping taps need no sleeps. */
function signal() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  const flag = { fired: false };
  return {
    promise,
    get fired() {
      return flag.fired;
    },
    fire: () => {
      flag.fired = true;
      resolve();
    },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('the round id of a send', () => {
  it('is one id for every line of a tap, whatever its station, and a new one for the next tap', async () => {
    const { db, commands } = await tablet();
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id, qty: 2 },
    );
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
    await commands.sendOrder(order.id);
    await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id, qty: 3 });
    await commands.sendOrder(order.id);

    const lines = (await readOrder(db, order.id))?.lines ?? [];
    const [food, drink, more] = [
      lines.find((l) => l.menu_item_id === TACO.id),
      lines.find((l) => l.menu_item_id === BEBIDA.id && l.qty === '1'),
      lines.find((l) => l.menu_item_id === BEBIDA.id && l.qty === '3'),
    ];
    expect(food?.round_id).toMatch(UUID);
    expect(drink?.round_id).toBe(food?.round_id);
    expect(more?.round_id).toMatch(UUID);
    expect(more?.round_id).not.toBe(food?.round_id);
  });

  it('keeps one round when a slow printer is confirmed after the tap (the bar timed out)', async () => {
    const memory = openTestDb();
    const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
    await migrate(db);
    await applySnapshot(
      db,
      snapshotOf({ stations: [COCINA, BARRA], menu_items: [TACO, BEBIDA], staff: [ANA] }),
    );
    let now = Date.parse('2026-12-16T18:00:00Z');
    const slowBar: PrintDriver = {
      print: (job) =>
        Promise.resolve(
          job.stationName === 'Barra' ? { ok: false, reason: 'timeout' } : { ok: true },
        ),
    };
    const commands = createOrderCommands(
      () => Promise.resolve(db),
      WHO,
      () => (now += 1000),
      () => slowBar,
    );
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
    const result = await commands.sendOrder(order.id);
    expect(result.failed).toHaveLength(1);
    // Minutes later the waiter saw the drinks ticket come out: "Sí, salió".
    now += 120_000;
    await commands.confirmSent(order.id, BARRA.id, result.failed[0]?.lineIds ?? []);

    const lines = (await readOrder(db, order.id))?.lines ?? [];
    const food = lines.find((l) => l.menu_item_id === TACO.id);
    const drink = lines.find((l) => l.menu_item_id === BEBIDA.id);
    expect(drink?.sent_at).not.toBeNull();
    expect(food?.round_id).toMatch(UUID);
    expect(drink?.round_id).toBe(food?.round_id);
  });

  // #1298: with a new taco, the kitchen prints this tap's own round first; the drink left from the
  // first tap still keeps the first tap's round.
  it.each([
    ['drink', BEBIDA],
    ['taco', TACO],
  ])(
    'keeps one round when the tap is simply tapped again after the bar timed out (a new %s)',
    async (_, more) => {
      const memory = openTestDb();
      const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
      await migrate(db);
      await applySnapshot(
        db,
        snapshotOf({ stations: [COCINA, BARRA], menu_items: [TACO, BEBIDA], staff: [ANA] }),
      );
      let now = Date.parse('2026-12-16T18:00:00Z');
      let barWorks = false;
      const bar: PrintDriver = {
        print: (job) =>
          Promise.resolve(
            job.stationName === 'Barra' && !barWorks
              ? { ok: false, reason: 'timeout' }
              : { ok: true },
          ),
      };
      const commands = createOrderCommands(
        () => Promise.resolve(db),
        WHO,
        () => (now += 1000),
        () => bar,
      );
      let order = await commands.addDish(
        { orderId: null, tableId: TABLE_ID },
        { menuItemId: TACO.id },
      );
      order = await commands.addDish(
        { orderId: order.id, tableId: null },
        { menuItemId: BEBIDA.id },
      );
      expect((await commands.sendOrder(order.id)).failed).toHaveLength(1);
      // The waiter ignores the question and taps Enviar again; a new drink goes with it.
      barWorks = true;
      await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: more.id, qty: 3 });
      await commands.sendOrder(order.id);

      const lines = (await readOrder(db, order.id))?.lines ?? [];
      const food = lines.find((l) => l.menu_item_id === TACO.id && l.qty === '1');
      const drink = lines.find((l) => l.menu_item_id === BEBIDA.id && l.qty === '1');
      const extra = lines.find((l) => l.qty === '3');
      expect(drink?.sent_at).not.toBeNull();
      expect(drink?.round_id).toBe(food?.round_id);
      expect(extra?.round_id).toMatch(UUID);
      expect(extra?.round_id).not.toBe(food?.round_id);
    },
  );

  it('a tap that sent nothing leaves no round behind: the next tap is one round (one station)', async () => {
    const memory = openTestDb();
    const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
    await migrate(db);
    await applySnapshot(db, snapshotOf({ stations: [COCINA], menu_items: [TACO], staff: [ANA] }));
    let now = Date.parse('2026-12-16T18:00:00Z');
    let works = false;
    const kitchen: PrintDriver = {
      print: () => Promise.resolve(works ? { ok: true } : { ok: false, reason: 'timeout' }),
    };
    const commands = createOrderCommands(
      () => Promise.resolve(db),
      WHO,
      () => (now += 1000),
      () => kitchen,
    );
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    expect((await commands.sendOrder(order.id)).failed).toHaveLength(1);
    works = true;
    order = await commands.addDish(
      { orderId: order.id, tableId: null },
      { menuItemId: TACO.id, qty: 3 },
    );
    await commands.sendOrder(order.id);

    const lines = (await readOrder(db, order.id))?.lines ?? [];
    expect(lines).toHaveLength(2);
    expect(lines[0]?.round_id).toMatch(UUID);
    expect(lines[1]?.round_id).toBe(lines[0]?.round_id);
  });

  it('keeps the round of a tap whose ticket is still printing when a second tap starts (#1296)', async () => {
    const memory = openTestDb();
    const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
    await migrate(db);
    await applySnapshot(
      db,
      snapshotOf({ stations: [COCINA, BARRA], menu_items: [TACO, BEBIDA], staff: [ANA] }),
    );
    let now = Date.parse('2026-12-16T18:00:00Z');
    let release: () => void = () => undefined;
    const stalled = new Promise<void>((resolve) => {
      release = resolve;
    });
    let stalls = 0;
    const atPrinter = signal();
    const setUp = signal();
    const printer: PrintDriver = {
      print: async (job) => {
        // Only the first kitchen ticket (tap 1's) is slow.
        if (job.stationName === 'Cocina' && stalls++ === 0) {
          atPrinter.fire();
          await stalled;
        }
        return { ok: true };
      },
    };
    const commands = createOrderCommands(
      () => Promise.resolve(db),
      WHO,
      () => {
        // Tap 2's setup reads the clock once, for its round id, right after it has read the lines.
        if (atPrinter.fired) setUp.fire();
        return (now += 1000);
      },
      () => printer,
    );
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
    const taco = order.lines?.find((l) => l.menu_item_id === TACO.id);
    const tap1 = commands.sendOrder(order.id, [taco?.id ?? '']);
    // Tap 1 is at the printer; tap 2's setup does not wait for it and sees the taco unsent.
    await atPrinter.promise;
    const tap2 = commands.sendOrder(order.id);
    await setUp.promise;
    release();
    await Promise.all([tap1, tap2]);

    const lines = (await readOrder(db, order.id))?.lines ?? [];
    const food = lines.find((l) => l.menu_item_id === TACO.id);
    const drink = lines.find((l) => l.menu_item_id === BEBIDA.id);
    expect(food?.sent_at).not.toBeNull();
    expect(drink?.sent_at).not.toBeNull();
    expect(food?.round_id).toMatch(UUID);
    expect(drink?.round_id).toMatch(UUID);
    expect(drink?.round_id).not.toBe(food?.round_id);
  });

  it('a second tap whose first tap failed at every station sends all its lines in one round (#1298)', async () => {
    const memory = openTestDb();
    const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
    await migrate(db);
    await applySnapshot(
      db,
      snapshotOf({ stations: [COCINA, BARRA], menu_items: [TACO, BEBIDA], staff: [ANA] }),
    );
    let now = Date.parse('2026-12-16T18:00:00Z');
    let release: () => void = () => undefined;
    const stalled = new Promise<void>((resolve) => {
      release = resolve;
    });
    const atPrinter = signal();
    const setUp = signal();
    let kitchenCalls = 0;
    let barCalls = 0;
    const printer: PrintDriver = {
      print: async (job) => {
        // Tap 1's kitchen ticket stalls, then times out, and so does its bar ticket; every later
        // ticket (tap 2's) works.
        if (job.stationName === 'Cocina' && kitchenCalls++ === 0) {
          atPrinter.fire();
          await stalled;
          return { ok: false, reason: 'timeout' };
        }
        if (job.stationName === 'Barra' && barCalls++ === 0)
          return { ok: false, reason: 'timeout' };
        return { ok: true };
      },
    };
    const commands = createOrderCommands(
      () => Promise.resolve(db),
      WHO,
      () => {
        if (atPrinter.fired) setUp.fire();
        return (now += 1000);
      },
      () => printer,
    );
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
    const firstTapIds = (order.lines ?? []).map((l) => l.id);
    // A dish added after tap 1 started only goes out with tap 2 (two stations at tap 1).
    const extra = await commands.addDish(
      { orderId: order.id, tableId: null },
      { menuItemId: TACO.id, qty: 3 },
    );
    const tap1 = commands.sendOrder(order.id, firstTapIds);
    await atPrinter.promise;
    const tap2 = commands.sendOrder(order.id);
    await setUp.promise;
    release();
    await Promise.all([tap1, tap2]);

    const lines = (await readOrder(db, extra.id))?.lines ?? [];
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line.sent_at).not.toBeNull();
    expect(lines[0]?.round_id).toMatch(UUID);
    expect(new Set(lines.map((line) => line.round_id)).size).toBe(1);
  });

  it('a first tap at two stations keeps its round when a second tap that added a dish overlaps (#1296)', async () => {
    const memory = openTestDb();
    const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
    await migrate(db);
    await applySnapshot(
      db,
      snapshotOf({ stations: [COCINA, BARRA], menu_items: [TACO, BEBIDA], staff: [ANA] }),
    );
    let now = Date.parse('2026-12-16T18:00:00Z');
    let release: () => void = () => undefined;
    const stalled = new Promise<void>((resolve) => {
      release = resolve;
    });
    const atPrinter = signal();
    const setUp = signal();
    let kitchenCalls = 0;
    let orderId = '';
    let firstTap: string[] = [];
    const printer: PrintDriver = {
      print: async (job) => {
        // Only tap 1's kitchen ticket is slow; every ticket prints.
        if (job.stationName === 'Cocina' && kitchenCalls++ === 0) {
          atPrinter.fire();
          await stalled;
        }
        // #1361: tap 1's Barra ticket is held until tap 2's Cocina ticket is saved, so the order
        // the two saves land in is the one the test is about, not whichever promise settles first.
        if (job.stationName === 'Barra') {
          for (let tries = 0; tries < 1000; tries++) {
            const saved = ((await readOrder(db, orderId))?.lines ?? []).some(
              (l) => !firstTap.includes(l.id) && l.sent_at != null,
            );
            if (saved) break;
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
        return { ok: true };
      },
    };
    const commands = createOrderCommands(
      () => Promise.resolve(db),
      WHO,
      () => {
        if (atPrinter.fired) setUp.fire();
        return (now += 1000);
      },
      () => printer,
    );
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
    const firstTapIds = (order.lines ?? []).map((l) => l.id);
    firstTap = firstTapIds;
    order = await commands.addDish(
      { orderId: order.id, tableId: null },
      { menuItemId: TACO.id, qty: 3 },
    );
    orderId = order.id;
    const tap1 = commands.sendOrder(order.id, firstTapIds);
    await atPrinter.promise;
    const tap2 = commands.sendOrder(order.id);
    await setUp.promise;
    release();
    await Promise.all([tap1, tap2]);

    const lines = (await readOrder(db, order.id))?.lines ?? [];
    const [taco, drink, extra] = [
      lines.find((l) => l.id === firstTapIds[0]),
      lines.find((l) => l.id === firstTapIds[1]),
      lines.find((l) => !firstTapIds.includes(l.id)),
    ];
    expect(taco?.round_id).toMatch(UUID);
    expect(drink?.round_id).toBe(taco?.round_id);
    expect(extra?.round_id).toMatch(UUID);
    expect(extra?.round_id).not.toBe(taco?.round_id);
  });

  it('two overlapping taps that timed out everywhere, then confirmed, are one round (#1298)', async () => {
    const memory = openTestDb();
    const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
    await migrate(db);
    await applySnapshot(
      db,
      snapshotOf({ stations: [COCINA, BARRA], menu_items: [TACO, BEBIDA], staff: [ANA] }),
    );
    let now = Date.parse('2026-12-16T18:00:00Z');
    let release: () => void = () => undefined;
    const stalled = new Promise<void>((resolve) => {
      release = resolve;
    });
    const atPrinter = signal();
    const setUp = signal();
    let kitchenCalls = 0;
    const printer: PrintDriver = {
      print: async (job) => {
        if (job.stationName === 'Cocina' && kitchenCalls++ === 0) {
          atPrinter.fire();
          await stalled;
        }
        return { ok: false, reason: 'timeout' };
      },
    };
    const commands = createOrderCommands(
      () => Promise.resolve(db),
      WHO,
      () => {
        if (atPrinter.fired) setUp.fire();
        return (now += 1000);
      },
      () => printer,
    );
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
    const firstTapIds = (order.lines ?? []).map((l) => l.id);
    order = await commands.addDish(
      { orderId: order.id, tableId: null },
      { menuItemId: TACO.id, qty: 3 },
    );
    const tap1 = commands.sendOrder(order.id, firstTapIds);
    await atPrinter.promise;
    const tap2 = commands.sendOrder(order.id);
    await setUp.promise;
    release();
    await Promise.allSettled([tap1, tap2]);
    const before = (await readOrder(db, order.id))?.lines ?? [];
    expect(before.every((line) => line.sent_at == null)).toBe(true);
    const food = before.filter((l) => l.menu_item_id === TACO.id).map((l) => l.id);
    const drink = before.filter((l) => l.menu_item_id === BEBIDA.id).map((l) => l.id);
    await commands.confirmSent(order.id, COCINA.id, food);
    await commands.confirmSent(order.id, BARRA.id, drink);

    const lines = (await readOrder(db, order.id))?.lines ?? [];
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line.sent_at).not.toBeNull();
    expect(lines[0]?.round_id).toMatch(UUID);
    expect(new Set(lines.map((line) => line.round_id)).size).toBe(1);
  });

  it('a repeated copy has no round until it is sent, and then has one of its own', async () => {
    const { db, commands } = await tablet();
    const first = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(first.id);
    const sent = (await readOrder(db, first.id))?.lines ?? [];
    const result = await commands.repeatRound(
      first.id,
      sent.map((line) => line.id),
    );
    const copy = (await readOrder(db, first.id))?.lines?.find((l) => l.id === result.added[0]);
    expect(copy?.round_id ?? null).toBeNull();
    await commands.sendOrder(first.id);
    const after = (await readOrder(db, first.id))?.lines ?? [];
    const sentCopy = after.find((l) => l.id === result.added[0]);
    expect(sentCopy?.round_id).toMatch(UUID);
    expect(sentCopy?.round_id).not.toBe(sent[0]?.round_id);
  });
});
