import type { PushResponse, Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { ConnectivityState } from '../connectivity/connectivity';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { LOCATION_ID, pullOf, shiftOf, snapshotOf } from './fixtures.testing';
import { createSyncEngine, type SyncApi } from './sync';

/**
 * #734 through the sync engine: the manager recounted this tablet's shift from the back office
 * while the tablet's close waited. The pull that brought the recount had to pass over it; once
 * the server says it already held the close (`unchanged`), the recount shows here.
 */

const T = Date.parse('2026-12-14T18:00:00Z');

const mine = shiftOf(700, { status: 'closed', updated_at: '2026-12-14T17:00:00Z' });
const recounted = {
  ...mine,
  recount: { counted_cash: 900, by: shiftOf(1).id, at: '2026-12-14T17:30:00Z' },
} as unknown as Shift;

/**
 * A server whose sequence holds one shift: the recount at number 11. A pull from before 11
 * brings it; a pull from 11 brings nothing. The first cash push fails before anything is
 * stored; the next is answered `unchanged`.
 */
function fakeServer() {
  const asked: string[] = [];
  let pushes = 0;
  const api: SyncApi = {
    snapshot: () => Promise.resolve(snapshotOf({ open_orders: [], cursor: '10' })),
    pull(_locationId, cursor) {
      asked.push(`pull ${cursor}`);
      return Promise.resolve(
        Number(cursor) < 11 ? pullOf('11', { shifts: [recounted] }) : pullOf(cursor),
      );
    },
    push: () => Promise.reject(new Error('no orders in this test')),
    pushCash(_locationId, docs) {
      asked.push('push cash');
      pushes += 1;
      if (pushes === 1) return Promise.reject(new Error('the server failed'));
      const answer: PushResponse = {
        server_time: '2026-12-14T18:00:00Z',
        results: docs.shifts.map((doc) => ({ entity: 'shift', id: doc.id, outcome: 'unchanged' })),
      };
      return Promise.resolve(answer);
    },
  };
  return { api, asked };
}

const connectivity = {
  getState: (): ConnectivityState => ({ network: 'online', api: 'unknown' }),
  subscribe: () => () => undefined,
};

describe('a recount made in the back office while this tablet waited shows here (#734)', () => {
  it('after a pull passed over it: the pull after the confirmed cash push starts before it', async () => {
    const server = fakeServer();
    const db = openTestDb();
    await migrate(db);
    await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '10' }));
    await db.batch([
      {
        sql: `INSERT INTO pos_shift (id, status, doc) VALUES (?, ?, ?)`,
        params: [mine.id, mine.status, JSON.stringify(mine)],
      },
      {
        sql: `INSERT INTO shift_pending (shift_id, rev, queued_at) VALUES (?, 1, ?)`,
        params: [mine.id, T],
      },
    ]);
    let clock = T;
    const engine = createSyncEngine({
      db: () => Promise.resolve(db),
      connectivity,
      pollMs: 1_000_000,
      now: () => clock,
    });
    engine.start({ api: server.api, locationId: LOCATION_ID, onUnpaired: () => undefined });
    const read = async () =>
      JSON.parse(
        String((await db.query(`SELECT doc FROM pos_shift WHERE id = ?`, [mine.id]))[0]?.doc),
      ) as Shift;

    await engine.syncNow();
    expect(server.asked).toEqual(['push cash', 'pull 10']);
    expect(await read()).toEqual(mine);
    clock += 60_000;
    await engine.syncNow();
    expect(server.asked.slice(2)).toEqual(['push cash', 'pull 10']);
    expect(await read()).toEqual(recounted);
    await engine.syncNow();
    expect(server.asked.slice(4)).toEqual(['pull 11']);
  });
});
