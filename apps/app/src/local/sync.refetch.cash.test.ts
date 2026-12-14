import type { PushResponse, Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { ConnectivityState } from '../connectivity/connectivity';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applySnapshot } from './apply';
import { nextCashBatch } from './cashOutbox';
import { LOCATION_ID, OTHER_LOCATION_ID, pullOf, shiftOf, snapshotOf } from './fixtures.testing';
import { createSyncEngine, type SyncApi } from './sync';

/**
 * #793: the snapshot put-off of #735 also holds while a CASH push is on its way (`cash_batch`),
 * as it does for an order push, and never for more than a few cycles.
 */

const T = Date.parse('2026-12-14T18:00:00Z');

const connectivity = {
  getState: (): ConnectivityState => ({ network: 'online', api: 'unknown' }),
  subscribe: () => () => undefined,
};

const askForSnapshot = (db: LocalDb) =>
  db.batch([
    { sql: `INSERT OR REPLACE INTO local_state (key, value) VALUES ('snapshot_due', '1')` },
  ]);

async function queueShift(db: LocalDb, s: Shift) {
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO pos_shift (id, status, doc) VALUES (?, ?, ?)`,
      params: [s.id, s.status, JSON.stringify(s)],
    },
    {
      sql: `INSERT OR REPLACE INTO shift_pending (shift_id, rev, queued_at) VALUES (?, 1, ?)`,
      params: [s.id, T],
    },
  ]);
}

/** A shift the server already has (no `shift_pending`) and a cash movement of it that waits. */
async function queueMovement(db: LocalDb, n: number, s: Shift) {
  const doc = {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    shift_id: s.id,
    kind: 'cash_in',
    amount: 500,
  };
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO pos_shift (id, status, doc) VALUES (?, ?, ?)`,
      params: [s.id, s.status, JSON.stringify(s)],
    },
    {
      sql: `INSERT INTO pos_cash_movement (id, shift_id, doc) VALUES (?, ?, ?)`,
      params: [doc.id, s.id, JSON.stringify(doc)],
    },
    {
      sql: `INSERT INTO cash_pending (movement_id, queued_at) VALUES (?, ?)`,
      params: [doc.id, T],
    },
  ]);
}

interface Options {
  /** How many cash pushes fail (the answer is lost) before one is answered. */
  cashFailures: number;
  /** How many snapshots fail before one is taken. */
  snapshotFailures?: number;
}

function fakeServer({ cashFailures, snapshotFailures = 0 }: Options) {
  const asked: string[] = [];
  let cash = 0;
  let snapshots = 0;
  const api: SyncApi = {
    snapshot() {
      asked.push('snapshot');
      snapshots += 1;
      if (snapshots <= snapshotFailures) return Promise.reject(new Error('the server failed'));
      return Promise.resolve(snapshotOf({ open_orders: [], cursor: '11' }));
    },
    pull(_locationId, cursor) {
      asked.push(`pull ${cursor}`);
      return Promise.resolve(pullOf(cursor));
    },
    push() {
      asked.push('push');
      return Promise.reject(new Error('no orders in this test'));
    },
    pushCash(_locationId, docs) {
      asked.push('pushCash');
      cash += 1;
      if (cash <= cashFailures) return Promise.reject(new Error('the answer was lost'));
      const answer: PushResponse = {
        server_time: '2026-12-14T18:00:00Z',
        results: [
          ...docs.shifts.map((doc) => ({ entity: 'shift' as const, id: doc.id })),
          ...docs.cashMovements.map((doc) => ({ entity: 'cash_movement' as const, id: doc.id })),
        ].map((each) => ({ ...each, outcome: 'applied' as const })),
      };
      return Promise.resolve(answer);
    },
  };
  return { api, asked };
}

async function setup(server: ReturnType<typeof fakeServer>) {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '10' }));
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
    // A failed cycle makes the engine pause: the next one starts after the pause.
    engine: {
      syncNow: async () => {
        await engine.syncNow();
        clock += 3_600_000_000;
      },
    },
  };
}

const snapshotsOf = (asked: string[]) => asked.filter((each) => each === 'snapshot').length;

describe('a snapshot asked for by a confirmed push waits for a lost cash answer (#793)', () => {
  it('waits for a cycle with no cash push on its way, then the snapshot comes', async () => {
    const server = fakeServer({ cashFailures: 1 });
    const { db, engine } = await setup(server);
    await queueShift(db, shiftOf(700));
    await askForSnapshot(db);
    // The first cash push is lost: its batch stays on its way. No snapshot beside it, but the
    // pull goes on from the cursor the device holds.
    await engine.syncNow();
    expect(server.asked).toEqual(['pushCash', 'pull 10']);
    // The push is answered: nothing is on its way any more, and the snapshot comes.
    await engine.syncNow();
    expect(server.asked.slice(2)).toEqual(['pushCash', 'snapshot', 'pull 11']);
  });

  it('a cash push that keeps failing holds the snapshot only a few cycles', async () => {
    const server = fakeServer({ cashFailures: 100 });
    const { db, engine } = await setup(server);
    await queueShift(db, shiftOf(700));
    await askForSnapshot(db);
    for (let cycle = 0; cycle < 5; cycle += 1) await engine.syncNow();
    expect(snapshotsOf(server.asked)).toBe(0);
    await engine.syncNow();
    expect(snapshotsOf(server.asked)).toBe(1);
    // Nothing waiting is lost meanwhile: the shift is still queued to be sent.
    const [waiting] = await db.query(`SELECT COUNT(*) AS n FROM shift_pending`);
    expect(Number(waiting?.n)).toBe(1);
  });

  it('a cash batch of another location does not hold the snapshot', async () => {
    const server = fakeServer({ cashFailures: 0 });
    const { db, engine } = await setup(server);
    await queueShift(db, shiftOf(700, { location_id: OTHER_LOCATION_ID }));
    // Written down for the other location, as a push there that lost its answer would be.
    await nextCashBatch(db, OTHER_LOCATION_ID, T);
    await askForSnapshot(db);
    await engine.syncNow();
    expect(server.asked).toEqual(['snapshot', 'pull 11']);
  });

  it('a batch of only movements does not hold the snapshot, and the movement still goes (#802)', async () => {
    const server = fakeServer({ cashFailures: 100 });
    const { db, engine } = await setup(server);
    await queueMovement(db, 800, shiftOf(700));
    await nextCashBatch(db, LOCATION_ID, T);
    await askForSnapshot(db);
    // The batch is out, but a snapshot cannot touch a movement: it comes at once.
    await engine.syncNow();
    expect(server.asked).toEqual(['pushCash', 'snapshot', 'pull 11']);
    // Coverage: the snapshot left the movement and its shift in place, still waiting to go.
    const [waiting] = await db.query(`SELECT COUNT(*) AS n FROM cash_pending`);
    expect(Number(waiting?.n)).toBe(1);
    const [kept] = await db.query(`SELECT COUNT(*) AS n FROM pos_cash_movement`);
    expect(Number(kept?.n)).toBe(1);
  });

  it('a movement that waits with its shift in the same batch still holds the snapshot (#802)', async () => {
    const server = fakeServer({ cashFailures: 1 });
    const { db, engine } = await setup(server);
    await queueShift(db, shiftOf(700));
    await queueMovement(db, 800, shiftOf(700));
    await askForSnapshot(db);
    await engine.syncNow();
    expect(server.asked).toEqual(['pushCash', 'pull 10']);
    await engine.syncNow();
    expect(server.asked.slice(2)).toEqual(['pushCash', 'snapshot', 'pull 11']);
  });

  it('a batch whose documents no longer wait does not hold the snapshot', async () => {
    const server = fakeServer({ cashFailures: 0 });
    const { db, engine } = await setup(server);
    await queueShift(db, shiftOf(700));
    await nextCashBatch(db, LOCATION_ID, T);
    // The shift was confirmed some other way: the batch row is all that is left of it.
    await db.batch([{ sql: `DELETE FROM shift_pending` }]);
    await askForSnapshot(db);
    await engine.syncNow();
    expect(server.asked).toEqual(['snapshot', 'pull 11']);
  });
});

describe('a snapshot that failed after the put-off is tried again next cycle (#793)', () => {
  it('does not wait another few cycles', async () => {
    const server = fakeServer({ cashFailures: 100, snapshotFailures: 1 });
    const { db, engine } = await setup(server);
    await queueShift(db, shiftOf(700));
    await askForSnapshot(db);
    for (let cycle = 0; cycle < 5; cycle += 1) await engine.syncNow();
    expect(snapshotsOf(server.asked)).toBe(0);
    // The sixth cycle tries the snapshot and it fails; the seventh tries it again.
    await engine.syncNow();
    expect(snapshotsOf(server.asked)).toBe(1);
    await engine.syncNow();
    expect(snapshotsOf(server.asked)).toBe(2);
  });
});
