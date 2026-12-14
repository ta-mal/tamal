import { ApiError, type Order, type PushResponse } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { ConnectivityState } from '../connectivity/connectivity';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applySnapshot } from './apply';
import { LOCATION_ID, order, pullOf, snapshotOf } from './fixtures.testing';
import { createSyncEngine, type SyncApi } from './sync';

const T = Date.parse('2026-12-13T18:00:00Z');
/** A deadlock fails the test in this time instead of hanging the run. */
const SOON = 2000;

function within<T>(promise: Promise<T>, ms = SOON): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => {
        reject(new Error(`stuck for ${String(ms)} ms`));
      }, ms),
    ),
  ]);
}

function apiError(
  code: ApiError['code'],
  status: number,
  extra: { retryAfterSeconds?: number } = {},
) {
  return new ApiError({
    operation: 'pushPosChanges',
    code,
    status,
    message: code,
    messageEs: code,
    ...extra,
  });
}
const UNREACHABLE = () => apiError('network_error', 0);

/**
 * A server that merges pushed orders by id, as `merge_push` does, and answers a repeated key
 * with the answer it gave the first time. `failures` are thrown in turn before anything is
 * stored; `lost` stores the push and then loses the answer on the way back.
 */
function fakeServer() {
  const asked: string[] = [];
  const stored = new Map<string, Order>();
  const answers = new Map<string, PushResponse>();
  const keys: string[] = [];
  const failures: Error[] = [];
  const control = { lost: 0, hold: null as Promise<void> | null };
  const api: SyncApi = {
    snapshot(locationId) {
      asked.push(`snapshot ${locationId}`);
      return Promise.resolve(snapshotOf({ open_orders: [] }));
    },
    pull(_locationId, cursor) {
      asked.push(`pull ${cursor}`);
      return Promise.resolve(pullOf(cursor));
    },
    pushCash: () => Promise.reject(new Error('no cash in this test')),
    async push(_locationId, orders, key) {
      asked.push(`push ${String(orders.length)}`);
      keys.push(key);
      if (control.hold !== null) await control.hold;
      const failure = failures.shift();
      if (failure !== undefined) throw failure;
      const answer = answers.get(key) ?? {
        server_time: '2026-12-13T18:00:00Z',
        results: orders.map((doc) => {
          const before = stored.get(doc.id);
          stored.set(doc.id, doc);
          const same = before !== undefined && JSON.stringify(before) === JSON.stringify(doc);
          return { entity: 'order' as const, id: doc.id, outcome: same ? 'unchanged' : 'applied' };
        }),
      };
      answers.set(key, answer);
      if (control.lost > 0) {
        control.lost -= 1;
        throw UNREACHABLE();
      }
      return answer;
    },
  };
  return { api, asked, stored, keys, failures, control };
}

function fakeConnectivity(network: ConnectivityState['network'] = 'online') {
  const state: ConnectivityState = { network, api: 'unknown' };
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: ConnectivityState['network']) {
      state.network = next;
      for (const listener of listeners) listener();
    },
  };
}

/** What `orderStore.ts` writes for a change of the device. */
async function sell(db: LocalDb, doc: Order, at = T): Promise<void> {
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO pos_order (id, status, table_id, doc) VALUES (?, ?, ?, ?)`,
      params: [doc.id, doc.status, doc.table_id ?? null, JSON.stringify(doc)],
    },
    {
      sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)
            ON CONFLICT (order_id) DO UPDATE SET rev = rev + 1, refused = NULL`,
      params: [doc.id, at],
    },
  ]);
}

async function setup(options: { network?: 'online' | 'offline'; snapshot?: boolean } = {}) {
  const db = openTestDb();
  await migrate(db);
  if (options.snapshot !== false) await applySnapshot(db, snapshotOf({ open_orders: [] }));
  const server = fakeServer();
  const connectivity = fakeConnectivity(options.network);
  let clock = T;
  const unpaired: string[] = [];
  const engine = createSyncEngine({
    db: () => Promise.resolve(db),
    connectivity,
    pollMs: 1_000_000,
    now: () => clock,
  });
  const stop = engine.start({
    api: server.api,
    locationId: LOCATION_ID,
    onUnpaired: (reason) => unpaired.push(reason),
  });
  const pending = async () => (await db.query(`SELECT order_id FROM order_pending`)).length;
  const advance = (ms: number) => {
    clock += ms;
  };
  return { db, server, connectivity, engine, stop, unpaired, pending, advance };
}

describe('the push (contract 5.3, rules 9 and 10)', () => {
  it('sends what waits before it pulls, and the server’s copy may then replace it', async () => {
    const { db, server, engine, pending } = await setup();
    await sell(db, order(1));
    await engine.syncNow();
    expect(server.asked).toEqual(['push 1', 'pull 10']);
    expect(await pending()).toBe(0);
    expect(engine.getState().outbox).toMatchObject({ waiting: 0, problem: null });
  });

  it('sends what waits before it takes a snapshot', async () => {
    const { db, server, engine } = await setup({ snapshot: false });
    await sell(db, order(1));
    await engine.syncNow();
    expect(server.asked).toEqual(['push 1', `snapshot ${LOCATION_ID}`, 'pull 10']);
  });

  it('20 orders sold with no network reach the server exactly once', async () => {
    const { db, server, connectivity, engine, pending } = await setup({ network: 'offline' });
    for (let n = 1; n <= 20; n += 1) await sell(db, order(n), T + n);
    await engine.syncNow();
    expect(server.asked).toEqual([]);
    expect(engine.getState().outbox.waiting).toBe(20);
    connectivity.set('online');
    await engine.syncNow();
    expect(server.stored.size).toBe(20);
    expect(await pending()).toBe(0);
    server.asked.length = 0;
    await engine.syncNow();
    expect(server.asked).toEqual(['pull 10']);
  });

  it('an answer lost on the way goes again under the same key and changes nothing', async () => {
    const { db, server, engine, pending } = await setup();
    await sell(db, order(1));
    server.control.lost = 1;
    await engine.syncNow();
    expect(await pending()).toBe(1);
    await engine.syncNow();
    expect(server.keys).toHaveLength(2);
    expect(server.keys[1]).toBe(server.keys[0]);
    expect(server.stored.size).toBe(1);
    expect(await pending()).toBe(0);
  });

  it('a network outage costs no try: it goes again as soon as the network is back', async () => {
    const { db, server, engine } = await setup();
    await sell(db, order(1));
    for (let n = 0; n < 5; n += 1) server.failures.push(UNREACHABLE());
    for (let n = 0; n < 5; n += 1) await engine.syncNow();
    expect(engine.getState().outbox).toMatchObject({ problem: 'unreachable', retryAt: null });
    expect(new Set(server.keys).size).toBe(1);
    await engine.syncNow();
    expect(server.stored.size).toBe(1);
  });

  it('a server failure waits longer each time; a Retry-After is obeyed', async () => {
    const { db, server, engine, advance } = await setup();
    await sell(db, order(1));
    server.failures.push(apiError('internal', 500));
    await engine.syncNow();
    const first = engine.getState().outbox.retryAt ?? 0;
    expect(first).toBeGreaterThan(T);
    // Before its time the push is not tried; the pull still runs.
    server.asked.length = 0;
    await engine.syncNow();
    expect(server.asked).toEqual(['pull 10']);
    advance(first - T);
    server.failures.push(apiError('rate_limited', 429, { retryAfterSeconds: 300 }));
    await engine.syncNow();
    expect(engine.getState().outbox.retryAt).toBe(first + 300_000);
    advance(300_000);
    await engine.syncNow();
    expect(server.stored.size).toBe(1);
    expect(engine.getState().outbox).toMatchObject({ problem: null, retryAt: null });
  });

  it('an order changed while its push is on the way stays waiting and goes next', async () => {
    const { db, server, engine, pending } = await setup();
    await sell(db, order(1));
    let release: () => void = () => undefined;
    server.control.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cycle = engine.syncNow();
    await within(
      (async () => {
        while (server.keys.length === 0) await new Promise((r) => setTimeout(r, 1));
      })(),
    );
    await sell(db, { ...order(1), note: 'sin cebolla' });
    server.control.hold = null;
    release();
    await within(cycle);
    expect(await pending()).toBe(1);
    await within(engine.syncNow());
    expect(await pending()).toBe(0);
    expect(server.stored.get(order(1).id)?.note).toBe('sin cebolla');
  });

  it('a 422 (the envelope’s) marks no order: it waits and goes again later', async () => {
    const { db, server, engine, advance } = await setup();
    await sell(db, order(1), T + 1);
    await sell(db, order(2), T + 2);
    server.failures.push(apiError('validation_error', 422));
    await engine.syncNow();
    expect(server.asked.filter((each) => each.startsWith('push'))).toEqual(['push 2']);
    expect(engine.getState().outbox).toMatchObject({ waiting: 2, refused: 0, problem: 'failed' });
    advance((engine.getState().outbox.retryAt ?? T) - T);
    await engine.syncNow();
    expect(server.stored.size).toBe(2);
  });

  it('a push too large is halved until it passes', async () => {
    const { db, server, engine } = await setup();
    await sell(db, order(1), T + 1);
    await sell(db, order(2), T + 2);
    server.failures.push(apiError('payload_too_large', 413));
    await engine.syncNow();
    expect(server.asked.filter((each) => each.startsWith('push'))).toEqual([
      'push 2',
      'push 1',
      'push 1',
    ]);
    expect(server.stored.size).toBe(2);
  });

  it('orders refused for this device or location stay waiting, and the push backs off', async () => {
    const { db, server, engine } = await setup();
    await sell(db, order(1));
    const wrong = server.api.push.bind(server.api);
    server.api.push = (locationId, orders, key) =>
      wrong(locationId, orders, key).then((answer) => ({
        ...answer,
        results: answer.results.map((each) => ({
          ...each,
          outcome: 'rejected' as const,
          code: 'wrong_location' as const,
        })),
      }));
    await engine.syncNow();
    expect(engine.getState().outbox).toMatchObject({ waiting: 1, refused: 0, problem: 'failed' });
    expect(engine.getState().outbox.retryAt).toBeGreaterThan(T);
  });

  it('a key the server says was used for other documents is dropped for a new one', async () => {
    const { db, server, engine } = await setup();
    await sell(db, order(1));
    server.failures.push(apiError('idempotency_conflict', 409));
    await engine.syncNow();
    await engine.syncNow();
    expect(server.keys[1]).not.toBe(server.keys[0]);
    expect(server.stored.size).toBe(1);
  });

  it('a revoked tablet keeps what it did not push, and says how many', async () => {
    const { db, server, engine, unpaired, pending } = await setup();
    await sell(db, order(1));
    server.failures.push(apiError('device_revoked', 401));
    await engine.syncNow();
    expect(unpaired).toEqual(['revoked']);
    expect(await within(engine.forget())).toBe(1);
    expect(await pending()).toBe(1);
    expect(engine.getState().outbox).toMatchObject({ elsewhere: 1 });
  });

  it('forgetting while a push is on the way neither hangs nor drops it', async () => {
    const { db, server, engine, pending } = await setup();
    await sell(db, order(1));
    let release: () => void = () => undefined;
    server.control.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.control.lost = 1;
    const cycle = engine.syncNow();
    await within(
      (async () => {
        while (server.keys.length === 0) await new Promise((r) => setTimeout(r, 1));
      })(),
    );
    const forgotten = engine.forget();
    release();
    expect(await within(forgotten)).toBe(1);
    await within(cycle);
    expect(await pending()).toBe(1);
  });

  it('a push that confirmed nothing pauses the push while the pull goes on', async () => {
    const { db, server, engine } = await setup();
    await sell(db, order(1));
    server.api.push = (_locationId, orders) => {
      server.asked.push(`push ${String(orders.length)}`);
      return Promise.resolve({ server_time: '2026-12-13T18:00:00Z', results: [] });
    };
    await within(engine.syncNow());
    expect(server.asked).toEqual(['push 1', 'pull 10']);
    expect(engine.getState().outbox).toMatchObject({ waiting: 1, problem: 'failed' });
    expect(engine.getState().outbox.retryAt).toBeGreaterThan(T);
    expect(engine.getState().problem).toBeNull();
    // Inside the pause the push is not tried again, the pull still is.
    await within(engine.syncNow());
    expect(server.asked).toEqual(['push 1', 'pull 10', 'pull 10']);
  });

  it('a cycle stopped between two pushes keeps the failures and the pause it had', async () => {
    const { db, server, engine, stop, advance } = await setup();
    for (let n = 1; n <= 101; n += 1) await sell(db, order(n), T + n);
    server.failures.push(apiError('validation_error', 422));
    await within(engine.syncNow());
    const failed = engine.getState().outbox;
    expect(failed).toMatchObject({ problem: 'failed' });
    advance((failed.retryAt ?? T) - T);
    let release: () => void = () => undefined;
    server.control.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cycle = engine.syncNow();
    await within(
      (async () => {
        while (server.keys.length < 2) await new Promise((r) => setTimeout(r, 1));
      })(),
    );
    stop();
    server.control.hold = null;
    release();
    await within(cycle);
    // Only the first batch went; the stop is not a clean push, so the problem is not cleared.
    expect(server.asked.filter((each) => each.startsWith('push'))).toEqual([
      'push 100',
      'push 100',
    ]);
    expect(engine.getState().outbox).toMatchObject({ problem: 'failed', retryAt: failed.retryAt });
  });

  it('a push that confirms some orders and misplaces others says so', async () => {
    const { db, server, engine } = await setup();
    await sell(db, order(1), T + 1);
    await sell(db, order(2), T + 2);
    const normal = server.api.push.bind(server.api);
    server.api.push = (locationId, orders, key) =>
      normal(locationId, orders, key).then((answer) => ({
        ...answer,
        results: answer.results.map((each, index) =>
          index === 0
            ? { ...each, outcome: 'rejected' as const, code: 'wrong_device' as const }
            : each,
        ),
      }));
    await within(engine.syncNow());
    expect(engine.getState().outbox).toMatchObject({ waiting: 1, misplaced: 1 });
  });

  it('what an earlier pairing said was misplaced is forgotten when a new one starts', async () => {
    const { db, server, engine, stop, unpaired } = await setup();
    await sell(db, order(1), T + 1);
    await sell(db, order(2), T + 2);
    const normal = server.api.push.bind(server.api);
    server.api.push = (locationId, orders, key) =>
      normal(locationId, orders, key).then((answer) => ({
        ...answer,
        results: answer.results.map((each, index) =>
          index === 0
            ? { ...each, outcome: 'rejected' as const, code: 'wrong_device' as const }
            : each,
        ),
      }));
    await within(engine.syncNow());
    expect(engine.getState().outbox.misplaced).toBe(1);
    stop();
    engine.start({ api: server.api, locationId: LOCATION_ID, onUnpaired: (r) => unpaired.push(r) });
    expect(engine.getState().outbox.misplaced).toBe(0);
    await engine.forget();
    expect(engine.getState().outbox.misplaced).toBe(0);
  });

  it('a refused order in its own pause still counts as misplaced on a cycle that sends nothing', async () => {
    const { db, server, engine } = await setup();
    await sell(db, order(1), T + 1);
    await sell(db, order(2), T + 2);
    const normal = server.api.push.bind(server.api);
    server.api.push = (locationId, orders, key) =>
      normal(locationId, orders, key).then((answer) => ({
        ...answer,
        results: answer.results.map((each, index) =>
          index === 0
            ? { ...each, outcome: 'rejected' as const, code: 'wrong_location' as const }
            : each,
        ),
      }));
    await within(engine.syncNow());
    await within(engine.syncNow());
    expect(engine.getState().outbox).toMatchObject({ waiting: 1, misplaced: 1 });
  });

  it('a failed cash push does not hide the pause of an order that got stuck (#718)', async () => {
    const { db, server, engine, advance } = await setup();
    await sell(db, order(1), T + 1);
    await sell(db, order(2), T + 2);
    const shiftId = '00000000-0000-4000-8000-000000000700';
    await db.batch([
      {
        sql: `INSERT INTO pos_shift (id, status, doc) VALUES (?, 'open', ?)`,
        params: [
          shiftId,
          JSON.stringify({ id: shiftId, location_id: LOCATION_ID, status: 'open' }),
        ],
      },
      {
        sql: `INSERT INTO shift_pending (shift_id, rev, queued_at) VALUES (?, 1, ?)`,
        params: [shiftId, T],
      },
    ]);
    // Cash fails with a server error that asks to come back in 1 s; order 1 is never answered.
    server.api.pushCash = () => Promise.reject(apiError('internal', 500, { retryAfterSeconds: 1 }));
    const normal = server.api.push.bind(server.api);
    server.api.push = (locationId, orders, key) =>
      normal(locationId, orders, key).then((answer) => ({
        ...answer,
        results: answer.results.filter((each) => each.id !== order(1).id),
      }));
    const pushes = () => server.asked.filter((line) => line.startsWith('push')).length;
    await within(engine.syncNow());
    expect(pushes()).toBe(1);
    // The cash pause (1 s) is over, the order's own pause (2 s) is not: it is not sent again.
    advance(1_500);
    await within(engine.syncNow());
    expect(pushes()).toBe(1);
    advance(1_000);
    await within(engine.syncNow());
    expect(pushes()).toBe(2);
  });

  it('a stalled cycle still counts the misplaced order that sits in its own pause (#724)', async () => {
    const { db, server, engine } = await setup();
    await sell(db, order(1), T + 1);
    await sell(db, order(2), T + 2);
    const normal = server.api.push.bind(server.api);
    server.api.push = (locationId, orders, key) =>
      normal(locationId, orders, key).then((answer) => ({
        ...answer,
        results: answer.results
          .filter((each) => each.id !== order(4).id)
          .map((each) =>
            each.id === order(1).id
              ? { ...each, outcome: 'rejected' as const, code: 'wrong_location' as const }
              : each,
          ),
      }));
    // Order 1 is refused for the location while order 2 goes through: it waits in its pause.
    await within(engine.syncNow());
    expect(engine.getState().outbox).toMatchObject({ waiting: 1, misplaced: 1 });
    // Order 4 is never answered and nothing else confirms: the cycle stalls. Order 1 is not
    // sent again (its pause runs) but is still misplaced, so the warning stays.
    await sell(db, order(4), T + 4);
    await within(engine.syncNow());
    expect(engine.getState().outbox).toMatchObject({ waiting: 2, problem: 'failed', misplaced: 1 });
  });

  it('an order whose pause ended but that a cycle never reached keeps its tries (#724)', async () => {
    const { db, server, engine, advance } = await setup();
    const unanswered = new Set([order(500).id, order(1).id]);
    const sent: string[] = [];
    let failNext = false;
    const normal = server.api.push.bind(server.api);
    server.api.push = (locationId, orders, key) => {
      sent.push(...orders.map((each) => each.id));
      if (failNext) {
        failNext = false;
        return Promise.reject(apiError('internal', 500));
      }
      return normal(locationId, orders, key).then((answer) => ({
        ...answer,
        results: answer.results.filter((each) => !unanswered.has(each.id)),
      }));
    };
    // Cycle 1: order 500 is never answered while 501 goes through: 500 waits 2 s.
    await sell(db, order(500), T + 10_000);
    await sell(db, order(501), T + 10_001);
    await within(engine.syncNow());
    // 101 older orders now wait; the oldest (1) is never answered.
    for (let n = 1; n <= 101; n += 1) await sell(db, order(n), T + n);
    // Cycle 2, after 500's pause: the first push of 100 gets order 1 stuck, the second (with 500
    // in it) fails with a 500 before 500 is settled.
    advance(3_000);
    sent.length = 0;
    const seen = server.api.push.bind(server.api);
    let calls = 0;
    server.api.push = (locationId, orders, key) => {
      calls += 1;
      failNext = calls === 2;
      return seen(locationId, orders, key);
    };
    await within(engine.syncNow());
    // Cycle 3: order 500 is sent again and stays stuck, a second time in a row.
    advance(2_500);
    sent.length = 0;
    await within(engine.syncNow());
    expect(sent).toContain(order(500).id);
    // Its second pause is 4 s: 2.5 s later it must not be sent again.
    advance(2_500);
    sent.length = 0;
    await within(engine.syncNow());
    expect(sent).not.toContain(order(500).id);
  });

  it('an order that was settled and is edited later starts again at the first pause (#724)', async () => {
    const { db, server, engine, advance } = await setup();
    let silent = true;
    const sent: string[] = [];
    const normal = server.api.push.bind(server.api);
    server.api.push = (locationId, orders, key) => {
      sent.push(...orders.map((each) => each.id));
      return normal(locationId, orders, key).then((answer) => ({
        ...answer,
        results: answer.results.filter((each) => !(silent && each.id === order(1).id)),
      }));
    };
    await sell(db, order(1), T + 1);
    await sell(db, order(2), T + 2);
    await within(engine.syncNow());
    // Answered after its pause: confirmed, so it leaves the queue.
    silent = false;
    advance(3_000);
    await within(engine.syncNow());
    expect(await server.stored.has(order(1).id)).toBe(true);
    // Edited later, unanswered once while another order goes through: the first pause (2 s).
    silent = true;
    await sell(db, order(1), T + 10_000);
    await sell(db, order(3), T + 10_001);
    await within(engine.syncNow());
    advance(2_500);
    sent.length = 0;
    await within(engine.syncNow());
    expect(sent).toContain(order(1).id);
  });

  it('an order the server never answers waits its own pause while others go through', async () => {
    const { db, server, engine, advance } = await setup();
    await sell(db, order(1), T + 1);
    await sell(db, order(2), T + 2);
    const normal = server.api.push.bind(server.api);
    server.api.push = (locationId, orders, key) =>
      normal(locationId, orders, key).then((answer) => ({
        ...answer,
        results: answer.results.filter((each) => each.id !== order(1).id),
      }));
    const pushes = () => server.asked.filter((line) => line.startsWith('push')).length;
    await within(engine.syncNow());
    expect(pushes()).toBe(1);
    await within(engine.syncNow());
    expect(pushes()).toBe(1);
    advance(3_000);
    await within(engine.syncNow());
    expect(pushes()).toBe(2);
  });
});
