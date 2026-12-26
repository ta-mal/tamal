import { ApiError, type Order, type PushResponse } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { ConnectivityState } from '../connectivity/connectivity';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applySnapshot } from './apply';
import { LOCATION_ID, order, pullOf, snapshotOf } from './fixtures.testing';
import { createSyncEngine, type SyncApi, type SyncState, syncStatus } from './sync';
import { notifyWrite } from './writes';

/**
 * TM-1563: the chip says "Al día" only when nothing waits to go up and the last cycle went well.
 * With no network, or a call that could not reach the server (the device may still say it is
 * online), it says "Sin internet · se guarda aquí" at once, not after the next cycle.
 */

const T = Date.parse('2026-12-25T18:00:00Z');

function apiError(code: ApiError['code'], status: number) {
  return new ApiError({
    operation: 'pushPosChanges',
    code,
    status,
    message: code,
    messageEs: code,
  });
}

/** A server that stores what is pushed; `failures` are thrown in turn before anything is stored. */
function fakeServer() {
  const failures: Error[] = [];
  const api: SyncApi = {
    snapshot: () => Promise.resolve(snapshotOf({ open_orders: [] })),
    pull: (_locationId, cursor) => Promise.resolve(pullOf(cursor)),
    pushCash: () => Promise.reject(new Error('no cash in this test')),
    push(_locationId, orders) {
      const failure = failures.shift();
      if (failure !== undefined) return Promise.reject(failure);
      const answer: PushResponse = {
        server_time: '2026-12-25T18:00:00Z',
        results: orders.map((doc) => ({
          entity: 'order' as const,
          id: doc.id,
          outcome: 'applied',
        })),
      };
      return Promise.resolve(answer);
    },
  };
  return { api, failures };
}

function fakeConnectivity() {
  const state: ConnectivityState = { network: 'online', api: 'unknown' };
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: Partial<ConnectivityState>) {
      Object.assign(state, next);
      for (const listener of listeners) listener();
    },
  };
}

/** What `orderStore.ts` writes for a sale of the device, and the signal it sends. */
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
  notifyWrite();
}

async function setup() {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_orders: [] }));
  const server = fakeServer();
  const connectivity = fakeConnectivity();
  const engine = createSyncEngine({
    db: () => Promise.resolve(db),
    connectivity,
    pollMs: 1_000_000,
    now: () => T,
  });
  engine.start({ api: server.api, locationId: LOCATION_ID, onUnpaired: () => undefined });
  await engine.syncNow();
  expect(syncStatus(engine.getState())).toBe('upToDate');
  const waiting = async (n: number) => {
    await expect.poll(() => engine.getState().outbox.waiting).toBe(n);
  };
  return { db, server, connectivity, engine, waiting };
}

describe('the chip while orders wait (TM-1563)', () => {
  it('the network goes with an order waiting: offline at once, never "Al día"', async () => {
    const { db, connectivity, engine, waiting } = await setup();
    await sell(db, order(1));
    await waiting(1);
    expect(syncStatus(engine.getState())).not.toBe('upToDate');
    connectivity.set({ network: 'offline' });
    expect(syncStatus(engine.getState())).toBe('offline');
    // A cycle asked for meanwhile asks nothing and keeps saying so.
    await engine.syncNow();
    expect(syncStatus(engine.getState())).toBe('offline');
  });

  it('a call that could not reach the server while the device says online counts as offline', async () => {
    const { connectivity, engine } = await setup();
    // `navigator.onLine` is true (a Wi-Fi with no internet); a call through `observeApi` failed.
    connectivity.set({ network: 'online', api: 'unreachable' });
    expect(syncStatus(engine.getState())).toBe('offline');
  });

  it('the network goes while the last pull is on its way: the cycle that ends still says offline', async () => {
    const { server, connectivity, engine } = await setup();
    let release: () => void = () => undefined;
    const pull = server.api.pull.bind(server.api);
    server.api.pull = (locationId, cursor, size) =>
      new Promise((resolve, reject) => {
        release = () => {
          pull(locationId, cursor, size).then(resolve, reject);
        };
      });
    const running = engine.syncNow();
    await expect.poll(() => engine.getState().phase).toBe('pulling');
    connectivity.set({ network: 'offline' });
    release();
    await running;
    expect(syncStatus(engine.getState())).toBe('offline');
  });

  it('a cycle that failed for a server reason: the network going says "offline", not the failure', async () => {
    const { server, connectivity, engine } = await setup();
    server.api.pull = () => Promise.reject(apiError('internal', 500));
    await engine.syncNow();
    expect(syncStatus(engine.getState())).toBe('attention');
    connectivity.set({ network: 'offline' });
    expect(syncStatus(engine.getState())).toBe('offline');
  });

  it('an app too old keeps saying so when the network goes', async () => {
    const { server, connectivity, engine } = await setup();
    server.api.pull = () => Promise.reject(apiError('upgrade_required', 426));
    await engine.syncNow();
    connectivity.set({ network: 'offline' });
    expect(syncStatus(engine.getState())).toBe('update');
    // TM-1568: a cycle that starts while offline (a sale asks for a push) keeps it too.
    await engine.syncNow();
    expect(syncStatus(engine.getState())).toBe('update');
  });

  // A guard: this already held before TM-1563 (a failed cycle said so); it must keep holding.
  it('a push that could not reach the server, the device saying online: offline', async () => {
    const { db, server, engine, waiting } = await setup();
    await sell(db, order(1));
    await waiting(1);
    server.failures.push(apiError('network_error', 0));
    await engine.syncNow();
    expect(syncStatus(engine.getState())).toBe('offline');
  });

  it('a push the server failed leaves the order waiting: it says so, not "Al día"', async () => {
    const { db, server, engine, waiting } = await setup();
    await sell(db, order(1));
    await waiting(1);
    server.failures.push(apiError('internal', 500));
    await engine.syncNow();
    expect(engine.getState().outbox.waiting).toBe(1);
    expect(syncStatus(engine.getState())).toBe('attention');
  });

  it('back online, the waiting order goes up and it is "Al día" again', async () => {
    const { db, connectivity, engine, waiting } = await setup();
    connectivity.set({ network: 'offline' });
    await sell(db, order(1));
    await waiting(1);
    expect(syncStatus(engine.getState())).toBe('offline');
    connectivity.set({ network: 'online', api: 'reachable' });
    await engine.syncNow(); // joins the cycle the network coming back started
    await waiting(0);
    expect(syncStatus(engine.getState())).toBe('upToDate');
  });
});

describe('"Al día" needs nothing waiting (TM-1563)', () => {
  const outbox: SyncState['outbox'] = {
    waiting: 0,
    refused: 0,
    elsewhere: 0,
    cashWaiting: 0,
    cashRefused: 0,
    cashElsewhere: 0,
    oldestQueuedAt: null,
    problem: null,
    retryAt: null,
    misplaced: 0,
  };
  const base: SyncState = {
    active: true,
    phase: 'idle',
    hasSnapshot: true,
    problem: null,
    lastSyncedAt: 1,
    changes: 0,
    leftover: false,
    outbox,
  };
  it.each<[Partial<SyncState['outbox']>, Partial<SyncState>, ReturnType<typeof syncStatus>]>([
    [{}, {}, 'upToDate'],
    [{ waiting: 1 }, {}, 'syncing'],
    [{ cashWaiting: 2 }, {}, 'syncing'],
    [{ waiting: 1, problem: 'failed' }, {}, 'attention'],
    [{ waiting: 1 }, { problem: 'unreachable' }, 'offline'],
    [{ waiting: 1 }, { problem: 'unreachable', phase: 'pulling' }, 'offline'],
    // Another location's orders are not on their way: nothing sends them from here.
    [{ elsewhere: 1, cashElsewhere: 1 }, {}, 'upToDate'],
    // TM-1568 (design 9, "No se pudo subir · avisa al gerente"): an order or a cash movement the
    // server refused, or an order it refused for this device or location (it stays waiting and
    // nothing sends it from here), is never "Al día" nor "Sincronizando…".
    [{ refused: 1, elsewhere: 1 }, {}, 'notUploaded'],
    [{ cashRefused: 1 }, {}, 'notUploaded'],
    [{ waiting: 1, misplaced: 1 }, {}, 'notUploaded'],
    // No internet still says so first: those orders do not go up meanwhile either.
    [{ refused: 1 }, { problem: 'unreachable' }, 'offline'],
  ])('outbox %o, state %o is %s', (box, patch, word) => {
    expect(syncStatus({ ...base, ...patch, outbox: { ...outbox, ...box } })).toBe(word);
  });
});
