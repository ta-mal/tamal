import { ApiError, type Order, type PushResponse, type PushResult } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applySnapshot } from './apply';
import { LOCATION_ID, order, snapshotOf } from './fixtures.testing';
import { type PushApi, pushOutbox, StalledPushError } from './push';

const NOW = Date.parse('2026-12-13T18:00:00Z');

async function withOrders(count: number): Promise<LocalDb> {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_orders: [] }));
  for (let n = 1; n <= count; n += 1) {
    const doc = order(n);
    await db.batch([
      {
        sql: `INSERT INTO pos_order (id, status, table_id, doc) VALUES (?, ?, NULL, ?)`,
        params: [doc.id, doc.status, JSON.stringify(doc)],
      },
      {
        sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)`,
        params: [doc.id, NOW + n],
      },
    ]);
  }
  return db;
}

const error = (code: ApiError['code'], status: number) =>
  new ApiError({ operation: 'pushPosChanges', code, status, message: code, messageEs: code });

/** Answers each push with `answer(orders)`, after throwing `failures` in turn. */
function server(
  answer: (orders: Order[]) => PushResult[] = (orders) =>
    orders.map((o) => ({ entity: 'order', id: o.id, outcome: 'applied' })),
  failures: Error[] = [],
) {
  const sizes: number[] = [];
  const api: PushApi = {
    push(_locationId, orders): Promise<PushResponse> {
      sizes.push(orders.length);
      const failure = failures.shift();
      if (failure !== undefined) return Promise.reject(failure);
      return Promise.resolve({ results: answer(orders), server_time: '2026-12-13T18:00:00Z' });
    },
  };
  return { api, sizes };
}

const waiting = async (db: LocalDb) =>
  Number((await db.query(`SELECT COUNT(*) AS n FROM order_pending`))[0]?.n);

describe('one push cycle', () => {
  it('halves a push a proxy says is too large (413 with a body of its own)', async () => {
    const db = await withOrders(2);
    const { api, sizes } = server(undefined, [error('bad_response', 413)]);
    await pushOutbox(db, api, LOCATION_ID, () => NOW);
    expect(sizes).toEqual([2, 1, 1]);
    expect(await waiting(db)).toBe(0);
  });

  it('stops between two pushes once the run was stopped', async () => {
    const db = await withOrders(101);
    const { api, sizes } = server();
    let stopped = false;
    const once: PushApi = {
      push: (...args) =>
        api.push(...args).finally(() => {
          stopped = true;
        }),
    };
    await pushOutbox(
      db,
      once,
      LOCATION_ID,
      () => NOW,
      () => stopped,
    );
    expect(sizes).toEqual([100]);
    expect(await waiting(db)).toBe(1);
  });

  it('a push that confirmed nothing ends in a stall, each order tried once', async () => {
    const db = await withOrders(101);
    const { api, sizes } = server(() => []);
    await expect(pushOutbox(db, api, LOCATION_ID, () => NOW)).rejects.toBeInstanceOf(
      StalledPushError,
    );
    expect(sizes).toEqual([100, 1]);
  });

  it('one order refused for the device among others confirmed does not stop the cycle', async () => {
    const db = await withOrders(2);
    const { api } = server((orders) =>
      orders.map((o, index) =>
        index === 0
          ? { entity: 'order', id: o.id, outcome: 'rejected', code: 'wrong_device' }
          : { entity: 'order', id: o.id, outcome: 'applied' },
      ),
    );
    await pushOutbox(db, api, LOCATION_ID, () => NOW);
    expect(await waiting(db)).toBe(1);
  });

  it('orders refused for the device do not hold back newer ones: the cycle goes on past them', async () => {
    const db = await withOrders(101);
    const { api, sizes } = server((orders) =>
      orders.length === 100
        ? orders.map((o, index) => ({
            entity: 'order',
            id: o.id,
            ...(index < 50
              ? { outcome: 'rejected', code: 'wrong_device' }
              : { outcome: 'applied' }),
          }))
        : orders.map((o) => ({ entity: 'order', id: o.id, outcome: 'applied' })),
    );
    const cycle = await pushOutbox(db, api, LOCATION_ID, () => NOW);
    expect(sizes).toEqual([100, 1]);
    expect(await waiting(db)).toBe(50);
    expect(cycle.misplaced).toBe(50);
  });

  it('a push that misplaced every order it carried ends the cycle: the next would be refused too', async () => {
    const db = await withOrders(101);
    const { api, sizes } = server((orders) =>
      orders.map((o) => ({ entity: 'order', id: o.id, outcome: 'rejected', code: 'wrong_device' })),
    );
    await expect(pushOutbox(db, api, LOCATION_ID, () => NOW)).rejects.toMatchObject({
      misplaced: 100,
    });
    expect(sizes).toEqual([100]);
  });

  it('orders all refused for their location (per document) do not hold back newer ones', async () => {
    const db = await withOrders(101);
    const { api, sizes } = server((orders) =>
      orders.length === 100
        ? orders.map((o) => ({
            entity: 'order',
            id: o.id,
            outcome: 'rejected',
            code: 'wrong_location',
          }))
        : orders.map((o) => ({ entity: 'order', id: o.id, outcome: 'applied' })),
    );
    const cycle = await pushOutbox(db, api, LOCATION_ID, () => NOW);
    expect(sizes).toEqual([100, 1]);
    expect(cycle.misplacedIds).toHaveLength(100);
  });

  it('says which orders it could not settle, and leaves paused ones out of the push', async () => {
    const db = await withOrders(101);
    const { api, sizes } = server((orders) =>
      orders.length === 100
        ? []
        : orders.map((o) => ({ entity: 'order', id: o.id, outcome: 'applied' })),
    );
    const first = await pushOutbox(db, api, LOCATION_ID, () => NOW);
    expect(first.stuck).toHaveLength(100);
    const second = await pushOutbox(
      db,
      api,
      LOCATION_ID,
      () => NOW,
      () => false,
      {
        paused: new Set(first.stuck),
      },
    );
    expect(sizes).toEqual([100, 1]);
    expect(second.stuck).toEqual([]);
  });

  it('counts the orders refused for the device even when a 413 ends the cycle', async () => {
    const db = await withOrders(101);
    const tally = { misplaced: 0 };
    const api: PushApi = {
      push(_locationId, orders): Promise<PushResponse> {
        if (orders.length === 1) return Promise.reject(error('payload_too_large', 413));
        return Promise.resolve({
          server_time: '2026-12-13T18:00:00Z',
          results: orders.map((o, index) => ({
            entity: 'order',
            id: o.id,
            outcome: index < 50 ? 'rejected' : 'unanswered',
            ...(index < 50 ? { code: 'wrong_device' } : {}),
          })) as PushResult[],
        });
      },
    };
    await expect(
      pushOutbox(
        db,
        api,
        LOCATION_ID,
        () => NOW,
        () => false,
        { tally },
      ),
    ).rejects.toMatchObject({ status: 413 });
    expect(tally.misplaced).toBe(50);
  });

  it('unanswered orders do not hold back newer ones either', async () => {
    const db = await withOrders(101);
    const { api, sizes } = server((orders) =>
      orders.length === 100
        ? []
        : orders.map((o) => ({ entity: 'order', id: o.id, outcome: 'applied' })),
    );
    await pushOutbox(db, api, LOCATION_ID, () => NOW);
    expect(sizes).toEqual([100, 1]);
    expect(await waiting(db)).toBe(100);
  });

  it('an oldest order too large alone (413) is skipped for the cycle, the rest goes', async () => {
    const db = await withOrders(3);
    const tooLarge = order(1).id;
    const sizes: number[] = [];
    const api: PushApi = {
      push(_locationId, orders): Promise<PushResponse> {
        sizes.push(orders.length);
        if (orders.some((o) => o.id === tooLarge))
          return Promise.reject(error('payload_too_large', 413));
        return Promise.resolve({
          server_time: '2026-12-13T18:00:00Z',
          results: orders.map((o) => ({ entity: 'order', id: o.id, outcome: 'applied' })),
        });
      },
    };
    await pushOutbox(db, api, LOCATION_ID, () => NOW);
    expect(sizes).toEqual([3, 1, 1, 1]);
    const left = await db.query(`SELECT order_id FROM order_pending`);
    expect(left.map((row) => String(row.order_id))).toEqual([tooLarge]);
  });

  it('a lone order too large that nothing else follows still throws the 413', async () => {
    const db = await withOrders(1);
    const { api, sizes } = server(undefined, [error('payload_too_large', 413)]);
    await expect(pushOutbox(db, api, LOCATION_ID, () => NOW)).rejects.toMatchObject({
      status: 413,
    });
    expect(sizes).toEqual([1]);
    expect(await waiting(db)).toBe(1);
  });

  it('takes a new key once for a 409; a second 409 waits', async () => {
    const db = await withOrders(1);
    const conflict = () => error('idempotency_conflict', 409);
    const { api, sizes } = server(undefined, [conflict(), conflict()]);
    await expect(pushOutbox(db, api, LOCATION_ID, () => NOW)).rejects.toMatchObject({
      code: 'idempotency_conflict',
    });
    expect(sizes).toEqual([1, 1]);
    expect(await waiting(db)).toBe(1);
  });
});
