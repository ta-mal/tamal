import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot, clearLocal } from './apply';
import {
  AGUA,
  ANA,
  GRINGA,
  id,
  item,
  LOCATION_ID,
  OTHER_LOCATION_ID,
  order,
  PASTOR,
  snapshotOf,
} from './fixtures.testing';
import { readTopSellers } from './topSellers';

/** "Lo más pedido" (#1243): what this device sold in the last 14 days, kept past the orders. */

const NOW = Date.parse('2026-12-20T18:00:00Z');
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

let lineNo = 1000;
interface LineSpec {
  item: { id: string };
  qty?: string;
  sentDaysAgo?: number | null;
  void?: boolean;
  supersededBy?: string;
  weight?: boolean;
}

function orderWith(n: number, lines: LineSpec[], location: string = LOCATION_ID): Order {
  return {
    ...order(n, 'closed'),
    location_id: location,
    lines: lines.map((spec) => {
      lineNo += 1;
      return {
        id: id(lineNo),
        menu_item_id: spec.item.id,
        qty: spec.qty ?? '1',
        sent_at: spec.sentDaysAgo === null ? null : daysAgo(spec.sentDaysAgo ?? 1),
        void: spec.void === true ? { at: daysAgo(1), by: ANA.id, reason_code: 'mistake' } : null,
        superseded_by: spec.supersededBy ?? null,
        sold_by_weight: spec.weight ?? null,
      };
    }),
  } as unknown as Order;
}

async function tablet(orders: Order[]) {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_orders: [], shift_orders: orders }));
  return db;
}

describe('the dishes this device sold most', () => {
  it('ranks by pieces sold in the last 14 days, a dish sold 15 days ago only is absent', async () => {
    const db = await tablet([
      orderWith(501, [
        { item: PASTOR, qty: '3' },
        { item: GRINGA, qty: '1' },
        { item: AGUA, qty: '1', sentDaysAgo: 15 },
      ]),
      orderWith(502, [{ item: GRINGA, qty: '1', sentDaysAgo: 13 }]),
      orderWith(503, [{ item: GRINGA, qty: '1', sentDaysAgo: 2 }]),
    ]);
    expect(await readTopSellers(db, NOW)).toEqual([PASTOR.id, GRINGA.id]);
    // 3 pastor and 3 gringa tie, and the menu's order breaks it: pastor is first on the menu.
  });

  it('counts only lines that were sent and still stand', async () => {
    const db = await tablet([
      orderWith(501, [
        { item: PASTOR, sentDaysAgo: null },
        { item: GRINGA, void: true },
        { item: AGUA, supersededBy: id(1) },
      ]),
    ]);
    expect(await readTopSellers(db, NOW)).toEqual([]);
  });

  it('counts a dish sold by weight as one sale, not as its kilos', async () => {
    const db = await tablet([
      orderWith(501, [
        { item: PASTOR, qty: '2' },
        { item: GRINGA, qty: '1.850', weight: true },
      ]),
    ]);
    expect(await readTopSellers(db, NOW)).toEqual([PASTOR.id, GRINGA.id]);
  });

  it('keeps the history when a new snapshot brings no old orders, and counts a line once', async () => {
    const db = await tablet([orderWith(501, [{ item: GRINGA, qty: '2' }])]);
    // The same order arrives again (a pull), then a snapshot with the shift's orders gone.
    await applySnapshot(
      db,
      snapshotOf({ open_orders: [], shift_orders: [orderWith(501, [{ item: PASTOR }])] }),
    );
    await applySnapshot(db, snapshotOf({ open_orders: [], shift_orders: [] }));
    expect(await readTopSellers(db, NOW)).toEqual(expect.arrayContaining([GRINGA.id]));
    const ranked = await readTopSellers(db, NOW);
    expect(ranked.filter((dish) => dish === GRINGA.id)).toHaveLength(1);
  });

  it("leaves out another location's sales, and the tablet's own when it leaves", async () => {
    const db = await tablet([
      orderWith(501, [{ item: PASTOR }]),
      orderWith(502, [{ item: GRINGA, qty: '5' }], OTHER_LOCATION_ID),
    ]);
    expect(await readTopSellers(db, NOW)).toEqual([PASTOR.id]);
    await clearLocal(db);
    const rows = await db.query(`SELECT COUNT(*) AS n FROM sold_line`);
    expect(Number(rows[0]?.n)).toBe(0);
  });

  it('a line from before the weight flag counts as one sale when the menu says kilos', async () => {
    const kilo = item(210, 'Arrachera por kilo', 48000, { sold_by_weight: true });
    const db = openTestDb();
    await migrate(db);
    await applySnapshot(
      db,
      snapshotOf({
        menu_items: [PASTOR, kilo],
        open_orders: [],
        shift_orders: [
          orderWith(501, [
            { item: PASTOR, qty: '2' },
            { item: kilo, qty: '0.350' },
          ]),
        ],
      }),
    );
    expect(await readTopSellers(db, NOW)).toEqual([PASTOR.id, kilo.id]);
  });

  it('a line of an odd shape is left out and never stops the order from being saved', async () => {
    const odd = orderWith(501, [{ item: PASTOR }]);
    (odd.lines as unknown as Record<string, unknown>[]).push(
      { id: null, menu_item_id: PASTOR.id, qty: '1', sent_at: daysAgo(1) },
      { id: id(9001), menu_item_id: null, qty: '1', sent_at: daysAgo(1) },
      { id: id(9002), menu_item_id: PASTOR.id, qty: null, sent_at: daysAgo(1) },
      { id: id(9003), menu_item_id: PASTOR.id, qty: '1', sent_at: 12345 },
    );
    const db = await tablet([odd]);
    const saved = await db.query(`SELECT COUNT(*) AS n FROM pos_order`);
    expect(Number(saved[0]?.n)).toBe(1);
    expect(await readTopSellers(db, NOW)).toEqual([PASTOR.id]);
  });

  it('a device with no sales has nothing to rank', async () => {
    expect(await readTopSellers(await tablet([]), NOW)).toEqual([]);
  });
});
