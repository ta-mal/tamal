import { ApiError, type Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { ConnectivityState } from '../connectivity/connectivity';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applySnapshot } from './apply';
import { LOCATION_ID, order, pullOf, snapshotOf } from './fixtures.testing';
import { createSyncEngine, type SyncApi } from './sync';

/**
 * A tablet a manager un-paired keeps the sales it has not sent (#924, #143): the tablet goes back
 * to pairing, forgets the location, and the outbox stays. Paired again to the same location, it
 * sends them. Every screen that finds out (stock, a PIN call, a QR refund, the pull) ends in
 * `forget` of this engine, so what survives it is proved here, and the screens in the e2e.
 */

const T = Date.parse('2026-12-13T18:00:00Z');
const SOLD = [1, 2, 3];

const revoked = (operation: 'pushPosChanges' | 'pullPosChanges') =>
  new ApiError({
    operation,
    code: 'device_revoked',
    status: 401,
    message: 'device_revoked',
    messageEs: 'Un gerente desvinculó esta tablet',
  });

function server(failWith: Error | null = null) {
  const stored = new Map<string, Order>();
  const api: SyncApi = {
    snapshot: () => Promise.resolve(snapshotOf({ open_orders: [] })),
    pull: (_location, cursor) =>
      failWith?.message === 'device_revoked'
        ? Promise.reject(failWith)
        : Promise.resolve(pullOf(cursor)),
    pushCash: () => Promise.reject(new Error('no cash in this test')),
    push(_location, orders) {
      if (failWith !== null) return Promise.reject(failWith);
      for (const doc of orders) stored.set(doc.id, doc);
      return Promise.resolve({
        server_time: '2026-12-13T18:00:00Z',
        results: orders.map((doc) => ({
          entity: 'order' as const,
          id: doc.id,
          outcome: 'applied',
        })),
      });
    },
  };
  return { api, stored };
}

const online = (): {
  getState: () => ConnectivityState;
  subscribe: () => () => void;
} => ({
  getState: () => ({ network: 'online', api: 'unknown' }),
  subscribe: () => () => undefined,
});

async function sell(db: LocalDb, doc: Order, at: number): Promise<void> {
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

const pendingIds = async (db: LocalDb) =>
  (await db.query(`SELECT order_id FROM order_pending ORDER BY order_id`)).map((r) =>
    String(r.order_id),
  );
const heldDocs = async (db: LocalDb) =>
  (await db.query(`SELECT id, doc FROM pos_order ORDER BY id`)).map((r) => [
    String(r.id),
    JSON.parse(String(r.doc)) as Order,
  ]);

describe('a revoked tablet keeps its unsent sales (#924)', () => {
  for (const operation of ['pushPosChanges', 'pullPosChanges'] as const) {
    it(`found out by the ${operation === 'pushPosChanges' ? 'push' : 'pull'}: the sales and their outbox rows survive, and go once paired again`, async () => {
      const db = openTestDb();
      await migrate(db);
      await applySnapshot(db, snapshotOf({ open_orders: [] }));
      for (const n of SOLD) await sell(db, order(n), T + n);
      const sold = await heldDocs(db);
      const ids = await pendingIds(db);
      expect(ids).toHaveLength(SOLD.length);

      // The pull is found out first when nothing waits; with sales waiting the push comes first.
      // Both answer `401 device_revoked`, so the one under test is the one that throws it.
      const dead = server(revoked(operation));
      if (operation === 'pullPosChanges')
        dead.api.push = () =>
          Promise.resolve({
            server_time: '2026-12-13T18:00:00Z',
            results: [],
          });
      const engine = createSyncEngine({
        db: () => Promise.resolve(db),
        connectivity: online(),
        pollMs: 1_000_000,
        now: () => T,
      });
      const unpaired: string[] = [];
      const stop = engine.start({
        api: dead.api,
        locationId: LOCATION_ID,
        onUnpaired: (reason) => unpaired.push(reason),
      });
      await engine.syncNow();
      stop();
      expect(unpaired).toEqual(['revoked']);

      // The app unpairs: the location's data goes, the unsent sales stay.
      expect(await engine.forget()).toBe(SOLD.length);
      expect(await pendingIds(db)).toEqual(ids);
      expect(await heldDocs(db)).toEqual(sold);

      // Paired again to the same location: the same sales reach the server, once.
      const alive = server();
      const again = engine.start({
        api: alive.api,
        locationId: LOCATION_ID,
        onUnpaired: (reason) => unpaired.push(reason),
      });
      await engine.syncNow();
      again();
      expect([...alive.stored.keys()].sort()).toEqual(sold.map(([id]) => id));
      expect(await pendingIds(db)).toEqual([]);
    });
  }
});
