import { ApiError, centavos, type PosSnapshot, type PullResponse } from '@tamal/api-client';
import { describe, expect, it, vi } from 'vitest';
import type { ConnectivityState } from '../connectivity/connectivity';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { readHeld } from './apply';
import {
  GRINGA,
  LOCATION_ID,
  OTHER_LOCATION_ID,
  PASTOR,
  pullOf,
  snapshotOf,
} from './fixtures.testing';
import { readMenu } from './queries';
import { createSyncEngine, type SyncApi, type SyncState, syncStatus } from './sync';
import { notifyWrite } from './writes';

function apiError(code: ApiError['code'], status: number) {
  return new ApiError({
    operation: 'pullPosChanges',
    code,
    status,
    message: code,
    messageEs: code,
  });
}

const UNREACHABLE = () => apiError('network_error', 0);

/** A server that answers from lists the test fills, and remembers what it was asked. */
function fakeServer() {
  const asked: string[] = [];
  const snapshots: (PosSnapshot | Error)[] = [];
  const pages: (PullResponse | Error)[] = [];
  const api: SyncApi = {
    snapshot(locationId) {
      asked.push(`snapshot ${locationId}`);
      const next = snapshots.shift() ?? snapshotOf();
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
    pull(_locationId, cursor) {
      asked.push(`pull ${cursor}`);
      const next = pages.shift() ?? pullOf(cursor);
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
    push: () => Promise.reject(new Error('nothing to push here')),
    pushCash: () => Promise.reject(new Error('nothing to push here')),
  };
  return { api, asked, snapshots, pages };
}

function fakeConnectivity(network: ConnectivityState['network'] = 'online') {
  const state: ConnectivityState = { network, api: 'unknown' };
  const listeners = new Set<() => void>();
  return {
    state,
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

async function setup(options: { network?: 'online' | 'offline'; db?: LocalDb } = {}) {
  const db = options.db ?? openTestDb();
  await migrate(db);
  const server = fakeServer();
  const connectivity = fakeConnectivity(options.network);
  const unpaired: string[] = [];
  const engine = createSyncEngine({
    db: () => Promise.resolve(db),
    connectivity,
    pollMs: 1_000_000,
  });
  const stop = engine.start({
    api: server.api,
    locationId: LOCATION_ID,
    onUnpaired: (reason) => unpaired.push(reason),
  });
  return { db, server, connectivity, engine, stop, unpaired };
}

describe('the sync engine (contract section 5)', () => {
  it('first run: takes the snapshot, pulls every page, and says it is up to date', async () => {
    const db = openTestDb();
    await migrate(db);
    const server = fakeServer();
    server.pages.push(pullOf('11', {}, true), pullOf('12'));
    const engine = createSyncEngine({
      db: () => Promise.resolve(db),
      connectivity: fakeConnectivity(),
      pollMs: 1_000_000,
    });
    engine.start({ api: server.api, locationId: LOCATION_ID, onUnpaired: () => undefined });
    await engine.syncNow();
    expect(server.asked).toEqual([`snapshot ${LOCATION_ID}`, 'pull 10', 'pull 11']);
    expect(await readHeld(db)).toEqual({ locationId: LOCATION_ID, cursor: '12' });
    expect(syncStatus(engine.getState())).toBe('upToDate');
    expect((await readMenu(db)).length).toBe(2);
  });

  it('a restart with no network asks nothing and works from what the device holds', async () => {
    const first = await setup();
    await first.engine.syncNow();
    first.stop();
    const again = await setup({ network: 'offline', db: first.db });
    await again.engine.syncNow();
    expect(again.server.asked).toEqual([]);
    expect(again.engine.getState().hasSnapshot).toBe(true);
    expect(syncStatus(again.engine.getState())).toBe('offline');
    expect((await readMenu(again.db))[0]?.items[0]?.name).toBe('Taco al pastor');
  });

  it('a sale written while offline is counted at once, with no cycle (#143)', async () => {
    const { engine, db } = await setup({ network: 'offline' });
    await engine.syncNow();
    expect(engine.getState().outbox.waiting).toBe(0);
    await db.batch([
      {
        sql: `INSERT INTO pos_order (id, status, doc) VALUES ('o-off', 'open', ?)`,
        params: [JSON.stringify({ id: 'o-off', location_id: LOCATION_ID })],
      },
      { sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES ('o-off', 1, 5)` },
    ]);
    notifyWrite();
    await vi.waitFor(() => {
      expect(engine.getState().outbox.waiting).toBe(1);
    });
    expect(engine.getState().outbox.oldestQueuedAt).toBe(5);
  });

  it('a price changed on the server arrives with the next pull', async () => {
    const { db, server, engine } = await setup();
    await engine.syncNow();
    server.pages.push(
      pullOf('11', { menu_items: { upserts: [{ ...PASTOR, price: centavos(2900) }] } }),
    );
    await engine.syncNow();
    expect((await readMenu(db))[0]?.items[0]?.price).toBe(2900);
  });

  it('a pull cut in the middle keeps the pages it saved and asks again from there', async () => {
    const { db, server, engine } = await setup();
    server.pages.push(
      pullOf('11', { menu_items: { deleted_ids: [GRINGA.id] } }, true),
      UNREACHABLE(),
    );
    await engine.syncNow();
    expect(await readHeld(db)).toEqual({ locationId: LOCATION_ID, cursor: '11' });
    expect(syncStatus(engine.getState())).toBe('offline');
    server.asked.length = 0;
    await engine.syncNow();
    expect(server.asked).toEqual(['pull 11']);
    expect(syncStatus(engine.getState())).toBe('upToDate');
  });

  it('a cursor too old: takes a new snapshot, then pulls from its cursor', async () => {
    const { server, engine } = await setup();
    await engine.syncNow();
    server.asked.length = 0;
    server.pages.push({ ...pullOf('99'), reset_required: true });
    server.snapshots.push(snapshotOf({ cursor: '40' }));
    await engine.syncNow();
    expect(server.asked).toEqual(['pull 10', `snapshot ${LOCATION_ID}`, 'pull 40']);
  });

  it('a device paired to another location starts over with that location', async () => {
    const db = openTestDb();
    await migrate(db);
    const first = await setup({ db });
    await first.engine.syncNow();
    first.stop();
    const server = fakeServer();
    server.snapshots.push(
      snapshotOf({ cursor: '5', location: { ...snapshotOf().location, id: OTHER_LOCATION_ID } }),
    );
    const engine = createSyncEngine({
      db: () => Promise.resolve(db),
      connectivity: fakeConnectivity(),
      pollMs: 1_000_000,
    });
    engine.start({ api: server.api, locationId: OTHER_LOCATION_ID, onUnpaired: () => undefined });
    await engine.syncNow();
    expect(server.asked[0]).toBe(`snapshot ${OTHER_LOCATION_ID}`);
    expect(await readHeld(db)).toEqual({ locationId: OTHER_LOCATION_ID, cursor: '5' });
  });

  it('a device holding another location, and no snapshot yet: says it holds none of its own (#697)', async () => {
    const db = openTestDb();
    await migrate(db);
    const first = await setup({ db });
    await first.engine.syncNow();
    first.stop();
    const engine = createSyncEngine({
      db: () => Promise.resolve(db),
      connectivity: fakeConnectivity(),
      pollMs: 1_000_000,
    });
    engine.start({
      api: { ...fakeServer().api, snapshot: () => Promise.reject(new TypeError('offline')) },
      locationId: OTHER_LOCATION_ID,
      onUnpaired: () => undefined,
    });
    await engine.syncNow();
    expect(engine.getState().hasSnapshot).toBe(false);
  });

  it('a revoked device token: says the tablet was un-paired and stops asking', async () => {
    const { server, engine, unpaired } = await setup();
    await engine.syncNow();
    server.pages.push(apiError('device_revoked', 401));
    await engine.syncNow();
    expect(unpaired).toEqual(['revoked']);
    server.asked.length = 0;
    await engine.syncNow();
    expect(server.asked).toEqual([]);
  });

  it('an unknown device token on the pull also un-pairs it', async () => {
    const { server, engine, unpaired } = await setup();
    await engine.syncNow();
    server.pages.push(apiError('unauthenticated', 401));
    await engine.syncNow();
    expect(unpaired).toEqual(['unknown']);
  });

  it('a server that is down or an app too old: keeps the data and says which', async () => {
    const { db, server, engine } = await setup();
    await engine.syncNow();
    server.pages.push(apiError('unavailable', 503));
    await engine.syncNow();
    expect(syncStatus(engine.getState())).toBe('offline');
    server.pages.push(apiError('upgrade_required', 426));
    await engine.syncNow();
    expect(syncStatus(engine.getState())).toBe('update');
    expect((await readMenu(db)).length).toBe(2);
  });

  it('a server that says "more" with the same cursor is an error, not an endless loop', async () => {
    const { server, engine } = await setup();
    server.pages.push(pullOf('10', {}, true));
    await engine.syncNow();
    expect(engine.getState().problem).toBe('failed');
    expect(syncStatus(engine.getState())).toBe('attention');
  });

  it('forget: waits for the cycle in flight, then leaves the database empty', async () => {
    const { db, server, engine } = await setup();
    await engine.syncNow();
    let release: (page: PullResponse) => void = () => undefined;
    server.api.pull = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const running = engine.syncNow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const forgotten = engine.forget();
    release(pullOf('11', { menu_items: { upserts: [PASTOR] } }));
    await Promise.all([running, forgotten]);
    expect(await readHeld(db)).toBeNull();
    expect(await db.query(`SELECT id FROM menu_item`)).toEqual([]);
  });

  it('forget in memory while the browser keeps a file it could not open: says what stays (#695)', async () => {
    const inner = openTestDb();
    const db: LocalDb = Object.create(inner, { fileOutOfReach: { value: true } }) as LocalDb;
    const { engine } = await setup({ db });
    await engine.syncNow();
    expect(engine.getState().leftover).toBe(false);
    await engine.forget();
    // This tab's own copy is empty, but the file is not: the person is told.
    expect(await inner.query(`SELECT id FROM menu_item`)).toEqual([]);
    expect(engine.getState().leftover).toBe(true);
  });

  it('forget with the data really emptied says nothing stays (#695)', async () => {
    const { engine } = await setup();
    await engine.syncNow();
    await engine.forget();
    expect(engine.getState().leftover).toBe(false);
  });

  it('a pairing that starts while forget is still emptying the database stays on', async () => {
    const { server, engine } = await setup();
    const forgotten = engine.forget();
    engine.start({ api: server.api, locationId: LOCATION_ID, onUnpaired: () => undefined });
    await forgotten;
    expect(engine.getState().active).toBe(true);
    await engine.syncNow();
    expect(syncStatus(engine.getState())).toBe('upToDate');
  });

  it('un-paired and paired again while a pull hangs: the new pairing keeps its data', async () => {
    const { db, server, engine } = await setup();
    await engine.syncNow();
    let release: (page: PullResponse) => void = () => undefined;
    server.api.pull = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const running = engine.syncNow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const forgotten = engine.forget();
    const next = fakeServer();
    next.snapshots.push(
      snapshotOf({ cursor: '7', location: { ...snapshotOf().location, id: OTHER_LOCATION_ID } }),
    );
    engine.start({ api: next.api, locationId: OTHER_LOCATION_ID, onUnpaired: () => undefined });
    const joined = engine.syncNow();
    release(pullOf('11'));
    await Promise.all([running, forgotten, joined]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(syncStatus(engine.getState())).toBe('upToDate');
    expect(await readHeld(db)).toEqual({ locationId: OTHER_LOCATION_ID, cursor: '7' });
  });

  it('the network coming back starts a sync by itself', async () => {
    const { server, engine, connectivity } = await setup({ network: 'offline' });
    await engine.syncNow();
    expect(server.asked).toEqual([]);
    connectivity.set('online');
    await engine.syncNow(); // joins the cycle the event started
    expect(server.asked[0]).toBe(`snapshot ${LOCATION_ID}`);
  });
});

describe('the one word the screen shows', () => {
  const base: SyncState = {
    active: true,
    phase: 'idle',
    hasSnapshot: true,
    problem: null,
    lastSyncedAt: 1,
    changes: 0,
    leftover: false,
    outbox: {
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
    },
  };
  it.each<[Partial<SyncState>, ReturnType<typeof syncStatus>]>([
    [{}, 'upToDate'],
    [{ phase: 'pulling' }, 'syncing'],
    [{ phase: 'snapshot', hasSnapshot: false }, 'syncing'],
    [{ lastSyncedAt: null }, 'syncing'],
    [{ problem: 'unreachable' }, 'offline'],
    [{ problem: 'unreachable', hasSnapshot: false }, 'offline'],
    [{ problem: 'failed' }, 'attention'],
    [{ problem: 'upgradeRequired' }, 'update'],
    [{ active: false }, 'off'],
  ])('%o is %s', (patch, word) => {
    expect(syncStatus({ ...base, ...patch })).toBe(word);
  });
});
