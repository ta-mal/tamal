import type { MenuItem, Order } from '@tamal/api-client';
import { afterEach, describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { AGUA, GRINGA, id, item, LOCATION_ID, order, PASTOR, snapshotOf } from './fixtures.testing';
import { noteServerTime, resetServerClock } from './serverClock';
import { readTopSellersOfDay } from './topSellers';

/**
 * #1770 (waiter loop r38 nit, proposed with "caja-de-ayer"): "Lo más pedido" keeps one order for
 * the whole business day. It ranks the 14 days before the day began (the location's cutoff, on
 * the server's clock), so today's sales never move a tile under a waiter's thumb. The fixture
 * location: Mexico City (UTC-6), cutoff 04:00; noon on 20 Dec, the day began at 10:00 UTC.
 */

const NOW = Date.parse('2026-12-20T18:00:00Z');
const YESTERDAY = '2026-12-19T20:00:00Z';
const THIS_MORNING = '2026-12-20T16:00:00Z';

/** Tonight's special: nobody sold it before today. */
const SPECIAL = { id: id(950) };

let lineNo = 2000;
function sold(n: number, lines: { item: { id: string }; qty: string; at: string }[]): Order {
  return {
    ...order(n, 'closed'),
    location_id: LOCATION_ID,
    lines: lines.map((spec) => {
      lineNo += 1;
      return {
        id: id(lineNo),
        menu_item_id: spec.item.id,
        qty: spec.qty,
        sent_at: spec.at,
        void: null,
        superseded_by: null,
        sold_by_weight: null,
      };
    }),
  } as unknown as Order;
}

/** Every dish the orders sold is on the tablet's menu; `archived` ones are not active. */
async function tablet(orders: Order[], archived: string[] = []) {
  const db = openTestDb();
  await migrate(db);
  const known = new Set([PASTOR.id, GRINGA.id, AGUA.id]);
  const extra: MenuItem[] = [];
  for (const o of orders) {
    for (const line of o.lines ?? []) {
      if (known.has(line.menu_item_id)) continue;
      known.add(line.menu_item_id);
      extra.push({
        ...item(0, `Plato ${String(extra.length)}`, 1000),
        id: line.menu_item_id,
        sort_order: 100 + extra.length,
        is_active: !archived.includes(line.menu_item_id),
      });
    }
  }
  await applySnapshot(
    db,
    snapshotOf({
      open_orders: [],
      shift_orders: orders,
      menu_items: [PASTOR, GRINGA, AGUA, ...extra],
    }),
  );
  return db;
}

afterEach(() => {
  resetServerClock();
});

describe('Lo más pedido keeps its order through the business day (#1770)', () => {
  it("today's sales do not reorder the tiles", async () => {
    const db = await tablet([
      sold(601, [
        { item: PASTOR, qty: '3', at: YESTERDAY },
        { item: GRINGA, qty: '2', at: YESTERDAY },
      ]),
      // this morning gringas sold well: they would pass pastor if today counted
      sold(602, [{ item: GRINGA, qty: '5', at: THIS_MORNING }]),
    ]);
    expect(await readTopSellersOfDay(db, NOW)).toEqual([PASTOR.id, GRINGA.id]);
  });

  it('a dish with no sale before today enters at the end once it has sold today (TM-2248)', async () => {
    const db = await tablet([
      sold(606, [
        { item: PASTOR, qty: '3', at: YESTERDAY },
        { item: GRINGA, qty: '2', at: YESTERDAY },
      ]),
      // tonight's special: nothing before today, so it goes after the ranked dishes
      sold(607, [{ item: SPECIAL, qty: '9', at: THIS_MORNING }]),
      // a ranked dish sold a lot today still keeps its place
      sold(608, [{ item: GRINGA, qty: '5', at: THIS_MORNING }]),
    ]);
    expect(await readTopSellersOfDay(db, NOW)).toEqual([PASTOR.id, GRINGA.id, SPECIAL.id]);
  });

  it('new dishes take the most sold today first and never push out more than three ranked slots', async () => {
    const news = [1, 2, 3, 4].map((n) => ({ id: id(900 + n) }));
    const ranked = Array.from({ length: 14 }, (_, n) => ({ id: id(700 + n) }));
    const db = await tablet([
      sold(
        609,
        ranked.map((item, n) => ({ item, qty: String(20 - n), at: YESTERDAY })),
      ),
      sold(
        610,
        news.map((item, n) => ({ item, qty: String(n + 1), at: THIS_MORNING })),
      ),
    ]);
    const got = (await readTopSellersOfDay(db, NOW)).slice(0, 12);
    // 12 slots: 9 ranked, then the 3 new dishes that sold most today (4, 3, 2 pieces)
    expect(got).toEqual([
      ...ranked.slice(0, 9).map((i) => i.id),
      news[3]?.id,
      news[2]?.id,
      news[1]?.id,
    ]);
  });

  it('the rest of the history follows the new dishes, so an archived dish leaves room (TM-2248)', async () => {
    const ranked = Array.from({ length: 14 }, (_, n) => ({ id: id(700 + n) }));
    const db = await tablet([
      sold(
        611,
        ranked.map((item, n) => ({ item, qty: String(20 - n), at: YESTERDAY })),
      ),
      sold(612, [{ item: SPECIAL, qty: '1', at: THIS_MORNING }]),
    ]);
    const got = await readTopSellersOfDay(db, NOW);
    expect(got.slice(0, 12)).toEqual([...ranked.slice(0, 11).map((i) => i.id), SPECIAL.id]);
    expect(got.slice(12)).toEqual(ranked.slice(11).map((i) => i.id));
  });

  it('a dish ranked past the 40 the tab reads is not new today (TM-2248)', async () => {
    const many = Array.from({ length: 50 }, (_, n) => ({ id: id(1000 + n) }));
    const db = await tablet([
      sold(
        613,
        many.map((item, n) => ({ item, qty: String(100 - n), at: YESTERDAY })),
      ),
      // rank 45 of the 14 days sells today: it has a history, so it is not pushed up as new
      sold(614, [{ item: many[44] ?? SPECIAL, qty: '9', at: THIS_MORNING }]),
    ]);
    const got = await readTopSellersOfDay(db, NOW);
    expect(got.slice(0, 12)).toEqual(many.slice(0, 12).map((i) => i.id));
  });

  it('an archived dish does not take one of the three new places (TM-2248)', async () => {
    const olds = Array.from({ length: 12 }, (_, n) => ({ id: id(700 + n) }));
    const gone = [1, 2, 3].map((n) => ({ id: id(960 + n) }));
    const db = await tablet(
      [
        sold(
          615,
          olds.map((item, n) => ({ item, qty: String(20 - n), at: YESTERDAY })),
        ),
        sold(616, [
          ...gone.map((item, n) => ({ item, qty: String(9 - n), at: THIS_MORNING })),
          { item: SPECIAL, qty: '1', at: THIS_MORNING },
        ]),
      ],
      gone.map((g) => g.id),
    );
    const got = await readTopSellersOfDay(db, NOW);
    // only the special is new and on the menu: it takes the 12th place, behind 11 ranked dishes
    expect(got.slice(9, 12)).toEqual([olds[9]?.id, olds[10]?.id, SPECIAL.id]);
  });

  it("a location's first day ranks what it has sold today", async () => {
    const db = await tablet([sold(603, [{ item: GRINGA, qty: '1', at: THIS_MORNING }])]);
    expect(await readTopSellersOfDay(db, NOW)).toEqual([GRINGA.id]);
  });

  it("the day begins on the server's clock, not the tablet's", async () => {
    const db = await tablet([
      sold(604, [
        { item: PASTOR, qty: '3', at: YESTERDAY },
        { item: GRINGA, qty: '1', at: YESTERDAY },
      ]),
      sold(605, [{ item: GRINGA, qty: '5', at: THIS_MORNING }]),
    ]);
    // The tablet reads 20 Dec 03:00 (before its cutoff: still the 19th's day, so the morning's
    // gringas would count); the server says noon of the 20th.
    const tablet20h = Date.parse('2026-12-20T09:00:00Z');
    // a gap over 3 hours is taken when two answers agree (`serverClock`)
    noteServerTime(new Date(NOW).toISOString(), tablet20h);
    noteServerTime(new Date(NOW).toISOString(), tablet20h);
    expect(await readTopSellersOfDay(db, tablet20h)).toEqual([PASTOR.id, GRINGA.id]);
  });
});
