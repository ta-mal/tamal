import { centavos, type Permission, type Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, AGUA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { PosError } from './orderDocs';
import { repeatLines } from './orderRepeat';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// #1241 "Repetir": a sent round comes back as new unsent lines.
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

async function sentRound(commands: Awaited<ReturnType<typeof tablet>>['commands']) {
  let order = await commands.addDish(
    { orderId: null, tableId: TABLE_ID },
    { menuItemId: TACO.id, qty: 2, note: 'Sin cebolla' },
  );
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
  await commands.sendOrder(order.id);
  return order.id;
}

describe('repeatRound', () => {
  it('adds new unsent copies at today price and leaves the sent lines alone', async () => {
    const { db, commands } = await tablet();
    const orderId = await sentRound(commands);
    const sent = (await readOrder(db, orderId))?.lines ?? [];
    expect(sent.every((line) => line.sent_at != null)).toBe(true);
    // The menu changed after the round went out: the taco costs more now.
    await applySnapshot(
      db,
      snapshotOf({
        menu_items: [{ ...TACO, price: centavos(2800), version: 2 }, BEBIDA],
        staff: [ANA],
      }),
    );

    const result = await commands.repeatRound(
      orderId,
      sent.map((line) => line.id),
    );

    expect(result.skipped).toEqual([]);
    expect(result.added).toHaveLength(2);
    expect(result.pieces).toBe(3);
    const lines = (await readOrder(db, orderId))?.lines ?? [];
    const copies = lines.filter((line) => result.added.includes(line.id));
    expect(copies).toHaveLength(2);
    for (const copy of copies) {
      expect(sent.map((line) => line.id)).not.toContain(copy.id);
      expect(copy.sent_at).toBeNull();
      expect(copy.replaces_line_id).toBeNull();
    }
    const taco = copies.find((line) => line.menu_item_id === TACO.id);
    expect(taco?.qty).toBe('2');
    expect(taco?.note).toBe('Sin cebolla');
    expect(taco?.price).toBe(2800);
    // What was sent is untouched.
    for (const before of sent) {
      expect(lines.find((line) => line.id === before.id)).toEqual(before);
    }
  });

  it('skips a dish that ran out and says which', async () => {
    const { db, commands } = await tablet();
    const orderId = await sentRound(commands);
    const sent = (await readOrder(db, orderId))?.lines ?? [];
    await applySnapshot(
      db,
      snapshotOf({
        menu_items: [TACO, { ...BEBIDA, is_available: false, version: 2 }],
        staff: [ANA],
      }),
    );
    const result = await commands.repeatRound(
      orderId,
      sent.map((line) => line.id),
    );
    expect(result.added).toHaveLength(1);
    expect(result.skipped).toEqual([{ name: BEBIDA.name, why: 'sold_out' }]);
  });

  it('repeats a dish not on the menu with its name, price and station (#1930)', async () => {
    const { db, commands } = await tablet();
    const FUERA = {
      ...PASTOR,
      id: id(290),
      name: 'Fuera de menú',
      price: centavos(100),
      open_price: true,
      off_menu: true,
      station_id: COCINA.id,
    };
    const base = snapshotOf({ stations: [COCINA, BARRA], menu_items: [TACO, FUERA], staff: [ANA] });
    await applySnapshot(db, base);
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      {
        menuItemId: FUERA.id,
        name: 'Quesadillas de flor',
        unitPrice: 9500,
        qty: 2,
        stationId: BARRA.id,
      },
    );
    order = await commands.addDish(
      { orderId: order.id, tableId: null },
      { menuItemId: FUERA.id, name: 'Langosta', unitPrice: 20000, stationId: COCINA.id },
    );
    await commands.sendOrder(order.id);
    const sent = (await readOrder(db, order.id))?.lines ?? [];
    // The location lowers its limit: the $200 dish now needs a manager's PIN.
    await applySnapshot(db, {
      ...base,
      location: { ...base.location, off_menu_pin_above: centavos(10000), version: 2 },
    });
    const result = await commands.repeatRound(
      order.id,
      sent.map((line) => line.id),
    );
    expect(result.skipped).toEqual([{ name: 'Langosta', why: 'other' }]);
    expect(result.added).toHaveLength(1);
    const lines = (await readOrder(db, order.id))?.lines ?? [];
    const copy = lines.find((l) => l.id === result.added[0]);
    expect(copy).toMatchObject({
      name: 'Quesadillas de flor',
      price: 9500,
      qty: '2',
      station_id: BARRA.id,
    });
  });

  // #2131: a dish the owner took off the menu is "gone", never "sold out" (that one may come back).
  it('names an archived dish as gone, not sold out', async () => {
    const { db, commands } = await tablet();
    const orderId = await sentRound(commands);
    const sent = (await readOrder(db, orderId))?.lines ?? [];
    await applySnapshot(
      db,
      snapshotOf({
        menu_items: [TACO, { ...BEBIDA, is_active: false, version: 2 }],
        staff: [ANA],
      }),
    );
    const result = await commands.repeatRound(
      orderId,
      sent.map((line) => line.id),
    );
    expect(result.added).toHaveLength(1);
    expect(result.skipped).toEqual([{ name: BEBIDA.name, why: 'gone' }]);
  });

  it('an archived dish that is also marked sold out is still gone', async () => {
    const { db, commands } = await tablet();
    const orderId = await sentRound(commands);
    const sent = (await readOrder(db, orderId))?.lines ?? [];
    await applySnapshot(
      db,
      snapshotOf({
        menu_items: [TACO, { ...BEBIDA, is_active: false, is_available: false, version: 2 }],
        staff: [ANA],
      }),
    );
    const result = await commands.repeatRound(
      orderId,
      sent.map((line) => line.id),
    );
    expect(result.skipped).toEqual([{ name: BEBIDA.name, why: 'gone' }]);
  });

  it('a dish the tablet no longer has is gone', async () => {
    const { db, commands } = await tablet();
    const orderId = await sentRound(commands);
    const sent = (await readOrder(db, orderId))?.lines ?? [];
    const order = await readOrder(db, orderId);
    if (order === null) throw new Error('order missing');
    const result = await repeatLines(
      order,
      sent.map((line) => line.id),
      { by: ANA.id, deviceId: WHO.deviceId, now: 1 },
      () => Promise.reject(new PosError('not_found', 'not on this device')),
    );
    expect(result.skipped.map((each) => each.why)).toEqual(['gone', 'gone']);
  });

  it('twice is two rounds, each with its own new ids', async () => {
    const { db, commands } = await tablet();
    const orderId = await sentRound(commands);
    const ids = ((await readOrder(db, orderId))?.lines ?? []).map((line) => line.id);
    const first = await commands.repeatRound(orderId, ids);
    const second = await commands.repeatRound(orderId, ids);
    expect(new Set([...ids, ...first.added, ...second.added]).size).toBe(6);
  });
});
