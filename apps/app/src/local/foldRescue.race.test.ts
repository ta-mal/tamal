import type { Order, Permission } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

/**
 * #1447 (proposed, recommended default): through the tablet's own database. Tablet C folds its
 * bill into A's while a take-off of C's dish, made on a tablet that still saw C open, is the
 * earlier void and stands on C. The tablet that rang the dish (C) carries it on to A's copy when
 * it looks for stranded dishes; any other tablet leaves it.
 */

const PERMISSIONS: Permission[] = ['pos.sell', 'pos.pay'];
const TABLE = id(401);
const DEVICE_A = id(900);
const DEVICE_C = id(902);

async function must(db: Parameters<typeof readOrder>[0], orderId: string): Promise<Order> {
  const order = await readOrder(db, orderId);
  if (order === null) throw new Error(`no order ${orderId}`);
  return order;
}

async function raced(off: { reason: string; early: number }) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      menu_items: [PASTOR],
      tables: [TABLE, id(402)].map((tableId, index) => ({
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
    );
  const [a, c] = [make(DEVICE_A, 'A'), make(DEVICE_C, 'C')] as const;
  const write = (order: Order) =>
    db.batch([
      {
        sql: `UPDATE pos_order SET status = ?, table_id = ?, doc = ? WHERE id = ?`,
        params: [order.status, order.table_id ?? null, JSON.stringify(order), order.id],
      },
    ]);
  const first = await a.addDish({ orderId: null, tableId: TABLE }, { menuItemId: PASTOR.id });
  const made = await c.addDish({ orderId: null, tableId: id(402) }, { menuItemId: PASTOR.id });
  await write({ ...made, table_id: TABLE, table_label: '6' });
  // Tablet C folds its bill into the older one (an auto-join folds the joining tablet's own).
  expect(await c.joinTableBills(TABLE, 'auto')).toBe(first.id);
  // What the server kept of C: the take-off (stamped before the fold) beat the fold's move.
  const folded = await must(db, made.id);
  const dish = (folded.lines ?? [])[0];
  if (dish?.void == null) throw new Error('the fold did not move the dish');
  const at = new Date(Date.parse(dish.void.at) - off.early).toISOString();
  const takeOff = { ...dish.void, at, reason_code: off.reason, by: id(301) };
  await write({ ...folded, lines: [{ ...dish, void: takeOff }] });
  return { db, a, c, first, made };
}

describe('a take-off that raced a fold, through the local database (#1447)', () => {
  it('the tablet that rang the dish carries it on to the copy on the bill that stays', async () => {
    const t = await raced({ reason: 'wrong_item', early: 500 });
    expect(await t.a.rescueStrandedDishes()).toEqual([]);
    expect(await t.c.rescueStrandedDishes()).toEqual([t.first.id]);
    const stays = await must(t.db, t.first.id);
    const copy = (stays.lines ?? []).find((line) => line.device_id === DEVICE_C);
    const mark = (stays.events ?? []).at(-1);
    expect(mark).toMatchObject({ kind: 'merged_in', by: ANA.id });
    expect(mark?.data).toMatchObject({ from_order_id: t.made.id, line_count: 0 });
    expect(copy?.void).toMatchObject({
      at: mark?.at,
      by: ANA.id,
      authorized_by: null,
      reason_code: 'wrong_item',
      was_prepared: false,
    });
    const gone = await must(t.db, t.made.id);
    expect((gone.events ?? []).at(-1)).toMatchObject({ kind: 'merged_out', at: mark?.at });
    // Carried once: nothing more to do.
    expect(await t.c.rescueStrandedDishes()).toEqual([]);
  });

  it('leaves the copy when the fold came first (its own move stands)', async () => {
    const t = await raced({ reason: 'merged', early: 0 });
    expect(await t.c.rescueStrandedDishes()).toEqual([]);
    const stays = await must(t.db, t.first.id);
    expect((stays.lines ?? []).every((line) => line.void == null)).toBe(true);
  });
});
