import type { Order, Permission, Shift, Station } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { copyPlan } from './foldIds';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { partlyOff, takenOff } from './partialVoid.testing';
import { readOrder } from './queries';
import { mergeOrders } from './transferDocs';

/**
 * #1431: two tablets fold one bill C, each into another open bill of the table: C's maker into its
 * own bill B while away, another tablet's tap into A. A and B each hold a copy of C's dish. When
 * A and B are joined, the dish goes over once.
 */

const TABLE = id(401);
const [DEVICE_A, DEVICE_B, DEVICE_C] = [id(900), id(901), id(902)];
const COCINA: Station = {
  id: id(701),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const shift: Shift = {
  id: id(700),
  location_id: LOCATION_ID,
  device_id: DEVICE_A,
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };
const PERMISSIONS: Permission[] = ['pos.sell', 'pos.pay'];

async function must(db: Parameters<typeof readOrder>[0], orderId: string): Promise<Order> {
  const order = await readOrder(db, orderId);
  if (order === null) throw new Error(`no order ${orderId}`);
  return order;
}

/** The fold of `source` into `target` with ids made from the two bills, as a tap writes it. */
async function fold(source: Order, target: Order, deviceId: string, now: number) {
  return mergeOrders(
    source,
    target,
    { by: ANA.id, deviceId, now },
    { automatic: true, sameParty: true, plan: await copyPlan(source, target) },
  );
}

/** A, B and C open on one table; C folded into B by its maker and into A by A's tap. */
async function foldedTwice() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA],
      menu_items: [{ ...PASTOR, station_id: COCINA.id }],
      open_shifts: [shift],
      tables: [TABLE, id(402), id(403), id(404)].map((tableId, index) => ({
        id: tableId,
        area_id: id(400),
        label: String(6 + index),
        version: 1,
      })),
      open_orders: [],
    }),
  );
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const make = (deviceId: string, prefix: string) =>
    createOrderCommands(
      () => Promise.resolve(db),
      { staffId: ANA.id, deviceId, folioPrefix: prefix, permissions: PERMISSIONS },
      () => (clock += 1000),
      () => driver,
    );
  const [a, b, c] = [make(DEVICE_A, 'A'), make(DEVICE_B, 'B'), make(DEVICE_C, 'C')] as const;
  const write = (order: Order) =>
    db.batch([
      {
        sql: `UPDATE pos_order SET status = ?, table_id = ?, doc = ? WHERE id = ?`,
        params: [order.status, order.table_id ?? null, JSON.stringify(order), order.id],
      },
    ]);
  const bill = async (who: typeof a, qty: number, own: string) => {
    const made = await who.addDish({ orderId: null, tableId: own }, { menuItemId: PASTOR.id, qty });
    const doc = { ...made, table_id: TABLE, table_label: '6' };
    await write(doc);
    return doc;
  };
  const first = await bill(a, 2, id(402));
  const second = await bill(b, 3, id(403));
  const third = await bill(c, 5, id(404));
  const intoB = await fold(third, second, DEVICE_C, clock + 500);
  await write(intoB.source);
  await write(intoB.target);
  const intoA = await fold(third, first, DEVICE_A, clock + 900);
  await write(intoA.target);
  const total = first.totals.total + second.totals.total + third.totals.total;
  return { db, a, b, first, second, total, write };
}

const qtys = (order: Order) =>
  (order.lines ?? [])
    .filter((line) => line.void == null)
    .map((line) => line.qty)
    .sort();

describe('a dish folded into both bills of a table goes over once when they join (#1431)', () => {
  it('by the tablet own tidy-up', async () => {
    const t = await foldedTwice();
    expect(qtys(await must(t.db, t.first.id))).toEqual(['2', '5']);
    expect(await t.b.joinTableBills(TABLE, 'auto')).toBe(t.first.id);
    const stays = await must(t.db, t.first.id);
    expect(qtys(stays)).toEqual(['2', '3', '5']);
    expect(stays.totals.total).toBe(t.total);
    expect((await must(t.db, t.second.id)).status).toBe('cancelled');
  });

  it('by the join sheet', async () => {
    const t = await foldedTwice();
    const stays = await t.b.mergeOrders(t.second.id, t.first.id);
    expect(qtys(stays)).toEqual(['2', '3', '5']);
    expect(stays.totals.total).toBe(t.total);
  });

  // #1440: whether the joining tablet had seen the copy taken off or not, the dish stays off:
  // the copy it would write has the id of the one taken off, which the server holds already.
  it('leaves the dish off when the copy on the bill that stays was taken off (#1440)', async () => {
    const t = await foldedTwice();
    await t.write(takenOff(await must(t.db, t.first.id), '5'));
    expect(await t.b.joinTableBills(TABLE, 'auto')).toBe(t.first.id);
    expect(qtys(await must(t.db, t.first.id))).toEqual(['2', '3']);
  });

  it('copies nothing when the copy on the bill that stays was partly taken off', async () => {
    const t = await foldedTwice();
    await t.write(partlyOff(await must(t.db, t.first.id), '5', '3'));
    expect(await t.b.joinTableBills(TABLE, 'auto')).toBe(t.first.id);
    expect(qtys(await must(t.db, t.first.id))).toEqual(['2', '3', '3']);
  });
});
