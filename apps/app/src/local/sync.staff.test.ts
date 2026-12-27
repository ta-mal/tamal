import type { PosSnapshot, PosStaff, PullResponse } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { ConnectivityState } from '../connectivity/connectivity';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { ANA, LOCATION_ID, pullOf, snapshotOf } from './fixtures.testing';
import { createSyncEngine, type StaffChange, type SyncApi, syncStatus } from './sync';

/**
 * #1764 ("personal-al-momento"): the staff list rides the sync. What a download or a pull says
 * about the staff, verifiers included, is handed to the tablet's list (`onStaff`) as it comes,
 * so a person a manager adds shows on the lock screen within a poll, and one given up leaves it.
 * The local database still keeps no verifier.
 */

const PEPE: PosStaff = { ...ANA, id: 'p-pepe', display_name: 'Pepe' };
const T5 = '2026-12-27T18:00:05.000Z';

function online() {
  const state: ConnectivityState = { network: 'online', api: 'unknown' };
  return { getState: () => state, subscribe: () => () => undefined };
}

async function setup(onStaff: (change: StaffChange) => Promise<void>) {
  const db = openTestDb();
  await migrate(db);
  const pages: PullResponse[] = [];
  const snapshots: PosSnapshot[] = [];
  const api: SyncApi = {
    snapshot: () => Promise.resolve(snapshots.shift() ?? snapshotOf()),
    pull: (_location, cursor) => Promise.resolve(pages.shift() ?? pullOf(cursor)),
    push: () => Promise.reject(new Error('nothing to push here')),
    pushCash: () => Promise.reject(new Error('nothing to push here')),
  };
  const engine = createSyncEngine({
    db: () => Promise.resolve(db),
    connectivity: online(),
    pollMs: 1e9,
  });
  engine.start({ api, locationId: LOCATION_ID, onUnpaired: () => undefined, onStaff });
  return { db, engine, pages };
}

describe('the staff list rides the sync (#1764)', () => {
  it('hands the download its whole staff list, then each pull its staff facts by id', async () => {
    const told: StaffChange[] = [];
    const { engine, pages } = await setup((change) => {
      told.push(change);
      return Promise.resolve();
    });
    pages.push({
      ...pullOf('11', { staff: { upserts: [PEPE], deleted_ids: [ANA.id] } }),
      server_time: T5,
    });
    await engine.syncNow();
    expect(told).toEqual([
      { all: [ANA], at: snapshotOf().generated_at },
      { upserts: [PEPE], deletedIds: [ANA.id], at: T5 },
    ]);
  });

  it('says nothing for a pull with no staff in it', async () => {
    const told: StaffChange[] = [];
    const { engine, pages } = await setup((change) => {
      told.push(change);
      return Promise.resolve();
    });
    await engine.syncNow();
    pages.push(pullOf('11', { staff: { upserts: [], deleted_ids: [] } }));
    await engine.syncNow();
    expect(told).toHaveLength(1);
  });

  it('keeps the verifier out of the local database: only the tablet list gets it', async () => {
    const told: StaffChange[] = [];
    const { engine, pages, db } = await setup((change) => {
      told.push(change);
      return Promise.resolve();
    });
    pages.push(pullOf('11', { staff: { upserts: [PEPE] } }));
    await engine.syncNow();
    const rows = await db.query(`SELECT doc FROM staff WHERE id = ?`, [PEPE.id]);
    expect(rows).toHaveLength(1);
    expect((JSON.parse(String(rows[0]?.doc)) as PosStaff).pin).toBeNull();
    expect(told.at(-1)).toEqual({ upserts: [PEPE], deletedIds: [], at: pullOf('11').server_time });
  });

  it('a staff list that cannot be saved never stops the sync', async () => {
    const { engine, pages } = await setup(() => Promise.reject(new Error('storage busy')));
    pages.push(pullOf('11', { staff: { upserts: [PEPE] } }));
    await engine.syncNow();
    expect(syncStatus(engine.getState())).toBe('upToDate');
  });
});
