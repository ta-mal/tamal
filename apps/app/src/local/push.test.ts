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
    pushCash: () => Promise.reject(new Error('no cash here')),
    push: (_locationId, orders): Promise<PushResponse> => {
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
      pushCash: api.pushCash,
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
      pushCash: () => Promise.reject(new Error('no cash here')),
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
      pushCash: () => Promise.reject(new Error('no cash here')),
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

  it('a lone order too large stops holding the page to go back to (#735)', async () => {
    const db = await withOrders(1);
    // A pull passed over it earlier: it is marked, and the page is held.
    await db.batch([
      { sql: `UPDATE order_pending SET skipped = 'pull'` },
      { sql: `INSERT INTO local_state (key, value) VALUES ('refetch_from', '10')` },
    ]);
    const { api } = server(undefined, [error('payload_too_large', 413)]);
    await expect(pushOutbox(db, api, LOCATION_ID, () => NOW)).rejects.toMatchObject({
      status: 413,
    });
    const [row] = await db.query(`SELECT skipped FROM order_pending`);
    expect(row?.skipped).toBe('snapshot');
    const held = await db.query(`SELECT 1 FROM local_state WHERE key = 'refetch_from'`);
    expect(held).toHaveLength(0);
  });

  it('a lone order too large leaves no push on its way: the snapshot and the pull are not held (#735)', async () => {
    const db = await withOrders(1);
    const { api } = server(undefined, [error('payload_too_large', 413)]);
    await expect(pushOutbox(db, api, LOCATION_ID, () => NOW)).rejects.toMatchObject({
      status: 413,
    });
    expect(await db.query(`SELECT 1 FROM push_batch`)).toHaveLength(0);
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

describe('the cash push (#175)', () => {
  const doneShift = {
    id: '00000000-0000-4000-8000-000000000700',
    location_id: LOCATION_ID,
    status: 'open',
  };

  async function withCash(): Promise<LocalDb> {
    const db = await withOrders(1);
    await db.batch([
      {
        sql: `INSERT INTO pos_shift (id, status, doc) VALUES (?, 'open', ?)`,
        params: [doneShift.id, JSON.stringify(doneShift)],
      },
      {
        sql: `INSERT INTO shift_pending (shift_id, rev, queued_at) VALUES (?, 1, ?)`,
        params: [doneShift.id, NOW],
      },
    ]);
    return db;
  }

  it('sends the waiting shift before the orders, and confirms it', async () => {
    const db = await withCash();
    const calls: string[] = [];
    const { api } = server();
    const both: PushApi = {
      push: (...args) => {
        calls.push('orders');
        return api.push(...args);
      },
      pushCash: (_location, docs) => {
        calls.push(`cash ${String(docs.shifts.length)}`);
        return Promise.resolve({
          server_time: '2026-12-13T18:00:00Z',
          results: docs.shifts.map((s) => ({ entity: 'shift', id: s.id, outcome: 'applied' })),
        });
      },
    };
    await pushOutbox(db, both, LOCATION_ID, () => NOW);
    expect(calls).toEqual(['cash 1', 'orders']);
    expect(Number((await db.query(`SELECT COUNT(*) AS n FROM shift_pending`))[0]?.n)).toBe(0);
  });

  /**
   * #1810 review (proposed): the cashier corrected the change offline in her open shift, then
   * closed it. The server marks a correction of hers that arrives once it holds the shift closed,
   * so the order goes first and the closed shift right after, in the same cycle; an open shift,
   * or a closed one no waiting correction names, still goes before the orders.
   */
  it("a closed shift a waiting order's change correction names goes after the orders", async () => {
    const closed = { ...doneShift, status: 'closed', close: { at: '2026-12-13T17:59:00Z' } };
    const other = { ...doneShift, id: '00000000-0000-4000-8000-000000000701', status: 'open' };
    const db = await withOrders(1);
    const [row] = await db.query(`SELECT id, doc FROM pos_order`);
    const doc = JSON.parse(String(row?.doc)) as Order;
    const fix = {
      id: '00000000-0000-4000-8000-000000000900',
      kind: 'change_corrected',
      at: '2026-12-13T17:58:00Z',
      by: '00000000-0000-4000-8000-000000000300',
      data: { payment_id: '00000000-0000-4000-8000-000000000800', shift_id: closed.id },
    };
    await db.batch([
      {
        sql: `UPDATE pos_order SET doc = ? WHERE id = ?`,
        params: [JSON.stringify({ ...doc, events: [...(doc.events ?? []), fix] }), doc.id],
      },
      ...[closed, other].map((s) => ({
        sql: `INSERT INTO pos_shift (id, status, doc) VALUES (?, ?, ?)`,
        params: [s.id, s.status, JSON.stringify(s)],
      })),
      ...[closed, other].map((s) => ({
        sql: `INSERT INTO shift_pending (shift_id, rev, queued_at) VALUES (?, 1, ?)`,
        params: [s.id, NOW],
      })),
    ]);
    const calls: string[] = [];
    const { api } = server();
    const both: PushApi = {
      push: (...args) => {
        calls.push('orders');
        return api.push(...args);
      },
      pushCash: (_location, docs) => {
        calls.push(`cash ${docs.shifts.map((s) => s.id.slice(-3)).join(' ')}`);
        return Promise.resolve({
          server_time: '2026-12-13T18:00:00Z',
          results: docs.shifts.map((s) => ({ entity: 'shift', id: s.id, outcome: 'applied' })),
        });
      },
    };
    await pushOutbox(db, both, LOCATION_ID, () => NOW);
    expect(calls).toEqual(['cash 701', 'orders', 'cash 700']);
    expect(Number((await db.query(`SELECT COUNT(*) AS n FROM shift_pending`))[0]?.n)).toBe(0);
  });

  it('a held close still goes when the orders push fails', async () => {
    const closed = { ...doneShift, status: 'closed', close: { at: '2026-12-13T17:59:00Z' } };
    const db = await withOrders(1);
    const [row] = await db.query(`SELECT id, doc FROM pos_order`);
    const doc = JSON.parse(String(row?.doc)) as Order;
    const fix = { id: '00000000-0000-4000-8000-000000000900', kind: 'change_corrected',
      data: { shift_id: closed.id } }; // prettier-ignore
    await db.batch([
      {
        sql: `UPDATE pos_order SET doc = ? WHERE id = ?`,
        params: [JSON.stringify({ ...doc, events: [...(doc.events ?? []), fix] }), doc.id],
      },
      {
        sql: `INSERT INTO pos_shift (id, status, doc) VALUES (?, 'closed', ?)`,
        params: [closed.id, JSON.stringify(closed)],
      },
      {
        sql: `INSERT INTO shift_pending (shift_id, rev, queued_at) VALUES (?, 1, ?)`,
        params: [closed.id, NOW],
      },
    ]);
    const calls: string[] = [];
    const both: PushApi = {
      push: () => {
        calls.push('orders');
        return Promise.reject(error('internal', 500));
      },
      pushCash: (_location, docs) => {
        calls.push(`cash ${String(docs.shifts.length)}`);
        return Promise.resolve({
          server_time: '2026-12-13T18:00:00Z',
          results: docs.shifts.map((s) => ({ entity: 'shift', id: s.id, outcome: 'applied' })),
        });
      },
    };
    await expect(pushOutbox(db, both, LOCATION_ID, () => NOW)).rejects.toThrow();
    expect(calls).toEqual(['orders', 'cash 1']);
    expect(Number((await db.query(`SELECT COUNT(*) AS n FROM shift_pending`))[0]?.n)).toBe(0);
  });

  it('takes a new key once for a 409 on the cash push', async () => {
    const db = await withCash();
    const keys: string[] = [];
    const { api } = server();
    let first = true;
    const both: PushApi = {
      push: api.push,
      pushCash: (_location, docs, key) => {
        keys.push(key);
        if (first) {
          first = false;
          return Promise.reject(error('idempotency_conflict', 409));
        }
        return Promise.resolve({
          server_time: '2026-12-13T18:00:00Z',
          results: docs.shifts.map((s) => ({ entity: 'shift', id: s.id, outcome: 'applied' })),
        });
      },
    };
    await pushOutbox(db, both, LOCATION_ID, () => NOW);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('a server failure of the cash push alone does not hold the sales back', async () => {
    const db = await withCash();
    const { api, sizes } = server();
    const broken: PushApi = {
      push: api.push,
      pushCash: () => Promise.reject(error('internal', 500)),
    };
    // The cycle still fails (the engine backs off and tries the cash again), after the orders.
    await expect(pushOutbox(db, broken, LOCATION_ID, () => NOW)).rejects.toMatchObject({
      code: 'internal',
    });
    expect(sizes).toEqual([1]);
    expect(await waiting(db)).toBe(0);
    expect(Number((await db.query(`SELECT COUNT(*) AS n FROM shift_pending`))[0]?.n)).toBe(1);
  });

  it('a failed cash push still tells the engine which orders got stuck (#718)', async () => {
    const db = await withCash();
    const { api } = server(() => []);
    const broken: PushApi = {
      push: api.push,
      pushCash: () => Promise.reject(error('internal', 500)),
    };
    const tally: { misplaced: number; stuck?: string[] } = { misplaced: 0 };
    // The cash error is the one reported, not the orders' "confirmed nothing".
    await expect(
      pushOutbox(db, broken, LOCATION_ID, () => NOW, undefined, { tally }),
    ).rejects.toMatchObject({
      code: 'internal',
    });
    expect(tally.stuck).toEqual([order(1).id]);
  });

  it('a network failure on the cash push stops the cycle and keeps the shift waiting', async () => {
    const db = await withCash();
    const { api } = server();
    const down: PushApi = {
      push: api.push,
      pushCash: () => Promise.reject(error('unavailable', 503)),
    };
    await expect(pushOutbox(db, down, LOCATION_ID, () => NOW)).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(Number((await db.query(`SELECT COUNT(*) AS n FROM shift_pending`))[0]?.n)).toBe(1);
  });
});
