import { ApiError, type Order, type PosSnapshot, type PushResponse } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { ConnectivityState } from '../connectivity/connectivity';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applySnapshot } from './apply';
import { LOCATION_ID, order, pullOf, snapshotOf } from './fixtures.testing';
import { readOrder } from './queries';
import { createSyncEngine, type SyncApi } from './sync';

/**
 * #720 through the sync engine: another tablet took a payment for an order while this one had
 * an unsent change of it. The pull that brought the payment had to pass over it; once the server says it
 * already held this tablet's change (`unchanged`), the payment still shows here.
 */

const T = Date.parse('2026-12-14T18:00:00Z');

const mine = { ...order(1), note: 'mía' } as Order;
const theirs = { ...order(1), note: 'mía', payments: [{ id: 'p-b' }] } as unknown as Order;

/**
 * A server whose sequence holds one order: B's copy at number 11. A pull from before 11 brings
 * it, as it is now; a pull from 11 brings nothing. The first push fails before anything is
 * stored; the next is answered `unchanged` (the server held this tablet's change already).
 */
function fakeServer(snapshot: PosSnapshot) {
  const asked: string[] = [];
  let pushes = 0;
  const api: SyncApi = {
    snapshot() {
      asked.push('snapshot');
      return Promise.resolve(snapshot);
    },
    pull(_locationId, cursor) {
      asked.push(`pull ${cursor}`);
      return Promise.resolve(
        Number(cursor) < 11 ? pullOf('11', { orders: [theirs] }) : pullOf(cursor),
      );
    },
    push(_locationId, orders) {
      asked.push('push');
      pushes += 1;
      if (pushes === 1) return Promise.reject(new Error('the server failed'));
      const answer: PushResponse = {
        server_time: '2026-12-14T18:00:00Z',
        results: orders.map((doc) => ({ entity: 'order', id: doc.id, outcome: 'unchanged' })),
      };
      return Promise.resolve(answer);
    },
    pushCash: () => Promise.reject(new Error('no cash in this test')),
  };
  return { api, asked };
}

const connectivity = {
  getState: (): ConnectivityState => ({ network: 'online', api: 'unknown' }),
  subscribe: () => () => undefined,
};

async function sell(db: LocalDb, doc: Order): Promise<void> {
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO pos_order (id, status, table_id, doc) VALUES (?, ?, ?, ?)`,
      params: [doc.id, doc.status, doc.table_id ?? null, JSON.stringify(doc)],
    },
    {
      sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)`,
      params: [doc.id, T],
    },
  ]);
}

async function setup(server: ReturnType<typeof fakeServer>, withSnapshot: boolean) {
  const db = openTestDb();
  await migrate(db);
  if (withSnapshot) await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '10' }));
  let clock = T;
  const engine = createSyncEngine({
    db: () => Promise.resolve(db),
    connectivity,
    pollMs: 1_000_000,
    now: () => clock,
  });
  engine.start({ api: server.api, locationId: LOCATION_ID, onUnpaired: () => undefined });
  return {
    db,
    engine,
    later: () => {
      clock += 60_000;
    },
  };
}

describe('a payment made elsewhere while this tablet waited shows here (#720)', () => {
  it('after a pull passed over it: the pull after the confirmed push starts before it', async () => {
    const server = fakeServer(snapshotOf({ open_orders: [], cursor: '10' }));
    const { db, engine, later } = await setup(server, true);
    await sell(db, mine);
    await engine.syncNow();
    expect(server.asked).toEqual(['push', 'pull 10']);
    expect(await readOrder(db, mine.id)).toEqual(mine);
    later();
    await engine.syncNow();
    expect(server.asked.slice(2)).toEqual(['push', 'pull 10']);
    expect(await readOrder(db, mine.id)).toEqual(theirs);
    await engine.syncNow();
    expect(server.asked.slice(4)).toEqual(['pull 11']);
  });

  it('after a snapshot passed over it: the confirmed push brings a new snapshot', async () => {
    const server = fakeServer(snapshotOf({ open_orders: [theirs], cursor: '11' }));
    const { db, engine, later } = await setup(server, false);
    await sell(db, mine);
    await engine.syncNow();
    expect(server.asked).toEqual(['push', 'snapshot', 'pull 11']);
    expect(await readOrder(db, mine.id)).toEqual(mine);
    later();
    await engine.syncNow();
    expect(server.asked.slice(3)).toEqual(['push', 'snapshot', 'pull 11']);
    expect(await readOrder(db, mine.id)).toEqual(theirs);
    expect(engine.getState().hasSnapshot).toBe(true);
  });
});

describe('a snapshot asked for by a confirmed push is not taken again and again (#735)', () => {
  const askForSnapshot = (db: LocalDb) =>
    db.batch([
      { sql: `INSERT OR REPLACE INTO local_state (key, value) VALUES ('snapshot_due', '1')` },
    ]);

  it('waits for a cycle with no push on its way: a lost answer does not cost a snapshot each cycle', async () => {
    const server = fakeServer(snapshotOf({ open_orders: [theirs], cursor: '11' }));
    const { db, engine, later } = await setup(server, true);
    await sell(db, mine);
    await askForSnapshot(db);
    // The first push fails: its batch stays on its way. No snapshot beside it, but the pull
    // goes on from the cursor the device holds, so a failing push never leaves the floor stale.
    await engine.syncNow();
    expect(server.asked).toEqual(['push', 'pull 10']);
    later();
    // The push is answered: nothing is on its way any more, and the snapshot comes.
    await engine.syncNow();
    expect(server.asked.slice(2)).toEqual(['push', 'snapshot', 'pull 11']);
  });

  it('a push that keeps failing for good holds the snapshot only a few cycles', async () => {
    const asked: string[] = [];
    const api: SyncApi = {
      snapshot() {
        asked.push('snapshot');
        return Promise.resolve(snapshotOf({ open_orders: [], cursor: '11' }));
      },
      pull(_locationId, cursor) {
        asked.push('pull');
        return Promise.resolve(pullOf(cursor));
      },
      push() {
        asked.push('push');
        return Promise.reject(new Error('the server failed'));
      },
      pushCash: () => Promise.reject(new Error('no cash in this test')),
    };
    const db = openTestDb();
    await migrate(db);
    await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '10' }));
    await sell(db, mine);
    await askForSnapshot(db);
    let clock = T;
    const engine = createSyncEngine({
      db: () => Promise.resolve(db),
      connectivity,
      pollMs: 1_000_000,
      now: () => clock,
    });
    engine.start({ api, locationId: LOCATION_ID, onUnpaired: () => undefined });
    for (let cycle = 0; cycle < 5; cycle += 1) {
      await engine.syncNow();
      clock += 3_600_000;
    }
    expect(asked.filter((each) => each === 'snapshot')).toHaveLength(0);
    await engine.syncNow();
    expect(asked.filter((each) => each === 'snapshot')).toHaveLength(1);
  });

  it('an order too large alone is no push on its way: the snapshot comes', async () => {
    const asked: string[] = [];
    const api: SyncApi = {
      snapshot() {
        asked.push('snapshot');
        return Promise.resolve(snapshotOf({ open_orders: [], cursor: '11' }));
      },
      pull(_locationId, cursor) {
        asked.push(`pull ${cursor}`);
        return Promise.resolve(pullOf(cursor));
      },
      push() {
        asked.push('push');
        return Promise.reject(
          new ApiError({
            operation: 'pushPosChanges',
            code: 'payload_too_large',
            status: 413,
            message: 'too large',
            messageEs: 'too large',
          }),
        );
      },
      pushCash: () => Promise.reject(new Error('no cash in this test')),
    };
    const db = openTestDb();
    await migrate(db);
    await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '10' }));
    await sell(db, mine);
    await askForSnapshot(db);
    const engine = createSyncEngine({
      db: () => Promise.resolve(db),
      connectivity,
      pollMs: 1_000_000,
      now: () => T,
    });
    engine.start({ api, locationId: LOCATION_ID, onUnpaired: () => undefined });
    await engine.syncNow();
    expect(asked).toEqual(['push', 'snapshot', 'pull 11']);
  });

  it('counts as the cycle’s snapshot: a reset right after it is not answered with a second one', async () => {
    const asked: string[] = [];
    const api: SyncApi = {
      snapshot() {
        asked.push('snapshot');
        return Promise.resolve(snapshotOf({ open_orders: [], cursor: '11' }));
      },
      pull() {
        asked.push('pull');
        return Promise.resolve({ ...pullOf('99'), reset_required: true });
      },
      push: () => Promise.reject(new Error('nothing to push')),
      pushCash: () => Promise.reject(new Error('no cash in this test')),
    };
    const db = openTestDb();
    await migrate(db);
    await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '10' }));
    await askForSnapshot(db);
    const engine = createSyncEngine({
      db: () => Promise.resolve(db),
      connectivity,
      pollMs: 1_000_000,
      now: () => T,
    });
    engine.start({ api, locationId: LOCATION_ID, onUnpaired: () => undefined });
    await engine.syncNow();
    expect(asked).toEqual(['snapshot', 'pull']);
    expect(engine.getState().problem).not.toBeNull();
  });
});
