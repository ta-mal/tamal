import { centavos, type Permission, type Shift, type Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, AGUA, GRINGA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// TM-1844 "Pedir lo mismo": the dishes of an old bill come back as an unsent order on a table.
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const OLD_TABLE = id(401);
const NEW_TABLE = id(402);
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
const PLATO = { ...GRINGA, station_id: COCINA.id };
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };
const SHIFT: Shift = {
  id: id(700 + 50),
  location_id: LOCATION_ID,
  device_id: id(901),
  business_date: '2026-12-16',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};
const TABLES = [
  { id: OLD_TABLE, area_id: id(400), label: '1', version: 1 },
  { id: NEW_TABLE, area_id: id(400), label: '2', version: 1 },
];

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  const menu = { stations: [COCINA, BARRA], tables: TABLES, staff: [ANA], open_shifts: [SHIFT] };
  await applySnapshot(db, snapshotOf({ ...menu, menu_items: [TACO, BEBIDA, PLATO] }));
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => driver,
  );
  return { db, commands, menu };
}

/** A paid, closed bill of two tacos with a note on a seat, a drink and a gringa. */
async function closedBill(commands: Awaited<ReturnType<typeof tablet>>['commands']) {
  let order = await commands.addDish(
    { orderId: null, tableId: OLD_TABLE },
    { menuItemId: TACO.id, qty: 2, note: 'Sin cebolla', seat: 2 },
  );
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: PLATO.id });
  await commands.sendOrder(order.id);
  const checkId = order.checks[0]?.id ?? '';
  const closed = await commands.pay(order.id, {
    checkId,
    method: 'cash',
    amount: 2 * 2500 + 3000 + 6500,
    tip: 0,
    tendered: 20000,
  });
  return closed;
}

describe('orderSame (Pedir lo mismo)', () => {
  it('copies every dish with its note and seat into a new unsent order with new ids', async () => {
    const { db, commands } = await tablet();
    const closed = await closedBill(commands);
    expect(closed.status).toBe('closed');

    const result = await commands.orderSame(closed.id, { tableId: NEW_TABLE });

    expect(result.skipped).toEqual([]);
    expect(result.added).toHaveLength(3);
    expect(result.pieces).toBe(4);
    expect(result.order.id).not.toBe(closed.id);
    expect(result.order.status).toBe('open');
    expect(result.order.table_id).toBe(NEW_TABLE);
    const lines = (await readOrder(db, result.order.id))?.lines ?? [];
    const oldIds = (closed.lines ?? []).map((line) => line.id);
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(oldIds).not.toContain(line.id);
      expect(line.sent_at).toBeNull();
      expect(line.replaces_line_id).toBeNull();
    }
    const taco = lines.find((line) => line.menu_item_id === TACO.id);
    expect(taco?.qty).toBe('2');
    expect(taco?.note).toBe('Sin cebolla');
    expect(taco?.seat).toBe(2);
    // The old bill is untouched: still closed, the same lines.
    const after = await readOrder(db, closed.id);
    expect(after?.status).toBe('closed');
    expect(after?.lines).toEqual(closed.lines);
  });

  it('prices every dish from today menu and money stays whole centavos', async () => {
    const { db, commands, menu } = await tablet();
    const closed = await closedBill(commands);
    const oldTaco = closed.lines?.find((line) => line.menu_item_id === TACO.id);
    expect(oldTaco?.price).toBe(2500);
    await applySnapshot(
      db,
      snapshotOf({
        ...menu,
        menu_items: [{ ...TACO, price: centavos(2800), version: 2 }, BEBIDA, PLATO],
      }),
    );

    const result = await commands.orderSame(closed.id, { tableId: NEW_TABLE });

    const taco = result.order.lines?.find((line) => line.menu_item_id === TACO.id);
    expect(taco?.price).toBe(2800);
    expect(Number.isInteger(result.order.totals.total)).toBe(true);
    const sum = (result.order.lines ?? []).reduce(
      (all, line) => all + Math.round(Number(line.price) * Number(line.qty)),
      0,
    );
    expect(sum).toBe(2 * 2800 + BEBIDA.price + PLATO.price);
  });

  it('skips a sold-out dish and one gone from the menu, and says which', async () => {
    const { db, commands, menu } = await tablet();
    const closed = await closedBill(commands);
    // The drink ran out; the gringa is off the menu; the taco stays.
    await applySnapshot(
      db,
      snapshotOf({
        ...menu,
        menu_items: [TACO, { ...BEBIDA, is_available: false, version: 2 }],
      }),
    );

    const result = await commands.orderSame(closed.id, { tableId: NEW_TABLE });

    expect(result.added).toHaveLength(1);
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        { name: BEBIDA.name, why: 'sold_out' },
        { name: PLATO.name, why: 'gone' },
      ]),
    );
    expect(result.skipped).toHaveLength(2);
    expect(result.order.lines).toHaveLength(1);
  });

  it('opens no order when nothing could be copied', async () => {
    const { db, commands, menu } = await tablet();
    const closed = await closedBill(commands);
    await applySnapshot(db, snapshotOf({ ...menu, menu_items: [] }));

    const result = await commands.orderSame(closed.id, { tableId: NEW_TABLE });

    expect(result.added).toEqual([]);
    expect(result.skipped).toHaveLength(3);
    const rows = await db.query(`SELECT id FROM pos_order WHERE table_id = ?`, [NEW_TABLE]);
    expect(rows).toEqual([]);
  });

  it('asking twice makes two orders worth of new ids, never the old ones', async () => {
    const { commands } = await tablet();
    const closed = await closedBill(commands);
    const first = await commands.orderSame(closed.id, { tableId: NEW_TABLE });
    const second = await commands.orderSame(closed.id, { tableId: null, name: 'Sr. Pérez' });
    const all = [...(closed.lines ?? []).map((line) => line.id), ...first.added, ...second.added];
    expect(new Set(all).size).toBe(9);
    expect(second.order.table_id).toBeNull();
    expect(second.order.name).toBe('Sr. Pérez');
  });
});
