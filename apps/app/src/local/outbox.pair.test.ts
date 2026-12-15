import { ApiError, type Order, type PushResponse } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applySnapshot } from './apply';
import { LOCATION_ID, order, snapshotOf } from './fixtures.testing';
import { nextBatch } from './outbox';
import { type PushApi, pushOutbox } from './push';

/**
 * TM-850 (follow-up of #170, client rule 17): two orders joined in one action leave in one
 * push, however the outbox would cut a push (100 orders, half a megabyte, a halved push, an
 * order skipped for the cycle).
 */

const NOW = Date.parse('2026-12-13T18:00:00Z');

async function fresh(): Promise<LocalDb> {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_orders: [] }));
  return db;
}

async function write(db: LocalDb, doc: Order, queuedAt: number): Promise<void> {
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO pos_order (id, status, table_id, doc) VALUES (?, ?, ?, ?)`,
      params: [doc.id, doc.status, doc.table_id ?? null, JSON.stringify(doc)],
    },
    {
      sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)`,
      params: [doc.id, queuedAt],
    },
  ]);
}

/** `source` is joined into `target`: the source says so (`merged_into_order_id`). */
const joined = (source: number, target: number, note = ''): [Order, Order] => [
  {
    ...order(source, 'cancelled'),
    merged_into_order_id: order(target).id,
    note,
  },
  { ...order(target), note },
];

const ids = (orders: readonly { id: string }[] | undefined) => orders?.map((o) => o.id);

describe('a joined pair in the next push', () => {
  it('is never cut by the count limit', async () => {
    const db = await fresh();
    await write(db, order(1), NOW + 1);
    await write(db, order(2), NOW + 2);
    const [source, target] = joined(3, 4);
    await write(db, source, NOW + 3);
    await write(db, target, NOW + 3);
    await write(db, order(5), NOW + 4);
    const first = await nextBatch(db, LOCATION_ID, NOW, 3);
    // 1, 2 and the source would have left the target behind: the pair waits for the next push.
    expect(ids(first?.orders)).toEqual([order(1).id, order(2).id]);
    expect(first?.more).toBe(true);
    const held = await nextBatch(db, LOCATION_ID, NOW, 4);
    expect(ids(held?.orders)).toEqual([order(1).id, order(2).id]); // the batch on its way, as is
  });

  it('stays whole when the join is saved between the two reads of the batch (#929)', async () => {
    const db = await fresh();
    await write(db, order(1), NOW);
    await write(db, order(3), NOW + 1);
    await write(db, order(4), NOW + 1);
    const [source, target] = joined(3, 4);
    let saved = false;
    // The join lands right after the first of the two reads that look for orders to push.
    const racing: LocalDb = Object.create(db, {
      query: {
        value: async (sql: string, params?: Parameters<LocalDb['query']>[1]) => {
          const rows = await db.query(sql, params);
          if (!saved && (sql.includes('IS NOT NULL') || sql.includes('ORDER BY p.queued_at'))) {
            saved = true;
            await db.batch([
              {
                sql: `UPDATE pos_order SET status = ?, doc = ? WHERE id = ?`,
                params: [source.status, JSON.stringify(source), source.id],
              },
              {
                sql: `UPDATE order_pending SET rev = rev + 1 WHERE order_id IN (?, ?)`,
                params: [source.id, target.id],
              },
              {
                sql: `UPDATE pos_order SET doc = ? WHERE id = ?`,
                params: [JSON.stringify(target), target.id],
              },
            ]);
          }
          return rows;
        },
      },
    }) as LocalDb;
    // The limit of two would cut between the source and the target if the join were not seen.
    const batch = await nextBatch(racing, LOCATION_ID, NOW, 2);
    expect(saved).toBe(true);
    expect(ids(batch?.orders)).toEqual([order(1).id]);
    const next = await nextBatch(db, LOCATION_ID, NOW, 2);
    expect(ids(next?.orders)).toEqual([order(1).id]);
  });

  it('ends the push before a join that reaches an order already taken from an earlier page (#929)', async () => {
    const db = await fresh();
    await write(db, order(1), NOW);
    // Orders 2 and 5 are joined to 3 and 6, which are skipped this cycle: their units are left out
    // whole, so the first page (of three) holds order 1 and two units that go nowhere.
    const [two, three] = joined(2, 3);
    const [five, six] = joined(5, 6);
    for (const each of [two, three, five, six]) await write(db, each, NOW + 1);
    await write(db, order(4), NOW + 2);
    const [one, four] = joined(1, 4);
    let pages = 0;
    // Order 1 joins order 4 right before the second page is read.
    const racing: LocalDb = Object.create(db, {
      query: {
        value: async (sql: string, params?: Parameters<LocalDb['query']>[1]) => {
          if (sql.includes('ORDER BY p.queued_at')) {
            pages += 1;
            if (pages === 2) {
              await db.batch([
                {
                  sql: `UPDATE pos_order SET status = ?, doc = ? WHERE id = ?`,
                  params: [one.status, JSON.stringify(one), one.id],
                },
                {
                  sql: `UPDATE pos_order SET doc = ? WHERE id = ?`,
                  params: [JSON.stringify(four), four.id],
                },
                {
                  sql: `UPDATE order_pending SET rev = rev + 1 WHERE order_id IN (?, ?)`,
                  params: [one.id, four.id],
                },
              ]);
            }
          }
          return db.query(sql, params);
        },
      },
    }) as LocalDb;
    const batch = await nextBatch(racing, LOCATION_ID, NOW, 3, new Set([three.id, six.id]));
    expect(pages).toBe(2);
    // Order 1 goes once, with the document it had; the join, saved since, waits for the next push.
    expect(ids(batch?.orders)).toEqual([order(1).id]);
    expect(batch?.orders[0]?.merged_into_order_id ?? null).toBeNull();
  });

  it('goes whole as the first of the push, even when the limit is one (a halved push)', async () => {
    const db = await fresh();
    const [source, target] = joined(1, 2);
    await write(db, source, NOW + 1);
    await write(db, target, NOW + 1);
    await write(db, order(3), NOW + 2);
    const batch = await nextBatch(db, LOCATION_ID, NOW, 1);
    expect(ids(batch?.orders)).toEqual([order(1).id, order(2).id]);
    expect(batch?.indivisible).toBe(true);
    expect(batch?.more).toBe(true);
  });

  it('is never cut by the size limit', async () => {
    const db = await fresh();
    const big = 'x'.repeat(200 * 1024);
    await write(db, { ...order(1), note: big }, NOW + 1);
    const [source, target] = joined(2, 3, big);
    await write(db, source, NOW + 2);
    await write(db, target, NOW + 2);
    const first = await nextBatch(db, LOCATION_ID, NOW);
    expect(ids(first?.orders)).toEqual([order(1).id]);
  });

  it('is found when its two orders are far apart in the queue', async () => {
    const db = await fresh();
    const [source, target] = joined(1, 2);
    await write(db, source, NOW + 1);
    await write(db, order(3), NOW + 2);
    await write(db, order(4), NOW + 3);
    await write(db, target, NOW + 9); // changed again later
    const first = await nextBatch(db, LOCATION_ID, NOW, 2);
    expect(ids(first?.orders)).toEqual([order(1).id, order(2).id]);
    const second = await nextBatch(db, LOCATION_ID, NOW + 1, 2);
    expect(ids(second?.orders)).toEqual([order(1).id, order(2).id]); // still the one on its way
  });

  it('keeps every source of one target together', async () => {
    const db = await fresh();
    await write(db, order(9), NOW + 1);
    for (const [source, queued] of [
      [1, 2],
      [2, 2],
    ] as const) {
      await write(db, joined(source, 3)[0], NOW + queued);
    }
    await write(db, order(3), NOW + 3);
    const batch = await nextBatch(db, LOCATION_ID, NOW, 3);
    expect(ids(batch?.orders)).toEqual([order(9).id]);
    const all = await nextBatch(db, LOCATION_ID, NOW, 100, new Set([order(9).id]));
    expect(ids(all?.orders)).toEqual([order(1).id, order(2).id, order(3).id]);
  });

  it('is skipped whole when one of its orders is skipped for the cycle', async () => {
    const db = await fresh();
    const [source, target] = joined(1, 2);
    await write(db, source, NOW + 1);
    await write(db, target, NOW + 1);
    await write(db, order(3), NOW + 2);
    const batch = await nextBatch(db, LOCATION_ID, NOW, 100, new Set([order(2).id]));
    expect(ids(batch?.orders)).toEqual([order(3).id]);
  });

  it('does not hold an order whose partner is no longer waiting', async () => {
    const db = await fresh();
    const [source] = joined(1, 2);
    await write(db, source, NOW + 1); // the target was confirmed already
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    expect(ids(batch?.orders)).toEqual([order(1).id]);
    expect(batch?.indivisible).toBe(false);
  });
});

const tooLarge = () =>
  new ApiError({
    operation: 'pushPosChanges',
    code: 'payload_too_large',
    status: 413,
    message: 'too large',
    messageEs: 'too large',
  });

describe('a joined pair that is too large for one push', () => {
  it('is not halved into two pushes: it is stuck as a pair, the rest goes', async () => {
    const db = await fresh();
    const [source, target] = joined(1, 2);
    await write(db, source, NOW + 1);
    await write(db, target, NOW + 1);
    await write(db, order(3), NOW + 2);
    const sizes: number[][] = [];
    const api: PushApi = {
      pushCash: () => Promise.reject(new Error('no cash here')),
      push(_locationId, orders): Promise<PushResponse> {
        sizes.push(orders.map((o) => Number(o.folio.slice(2))));
        if (orders.some((o) => o.id === order(1).id)) return Promise.reject(tooLarge());
        return Promise.resolve({
          server_time: '2026-12-13T18:00:00Z',
          results: orders.map((o) => ({ entity: 'order', id: o.id, outcome: 'applied' })),
        });
      },
    };
    await pushOutbox(db, api, LOCATION_ID, () => NOW);
    // The push of all three is halved to one unit: the pair, whole. It is too large too, so it
    // is stuck as a pair (never 1 and 2 apart); order 3 goes after it.
    expect(sizes).toEqual([[1, 2, 3], [1, 2], [3]]);
    const left = await db.query(`SELECT order_id FROM order_pending ORDER BY order_id`);
    expect(left.map((row) => String(row.order_id))).toEqual([order(1).id, order(2).id].sort());
  });
});
