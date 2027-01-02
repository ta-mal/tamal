import type { Centavos, PosSnapshot, PullResponse } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { ConnectivityState } from '../connectivity/connectivity';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { LOCATION_ID, PASTOR, pullOf, snapshotOf } from './fixtures.testing';
import { createSyncEngine, type SyncApi, syncStatus } from './sync';

/**
 * TM-2129: a cycle that brought a menu (the snapshot, or a pull page with dishes or option
 * groups) tells the tablet once (`onMenu`), after the pull is written, so the unsent lines take
 * the new prices; a cycle that brought no menu says nothing, and a failure there is not the
 * sync's.
 */
function online() {
  const state: ConnectivityState = { network: 'online', api: 'unknown' };
  return { getState: () => state, subscribe: () => () => undefined };
}

async function setup(onMenu: () => Promise<void>) {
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
  engine.start({ api, locationId: LOCATION_ID, onUnpaired: () => undefined, onMenu });
  return { db, engine, pages };
}

describe('a new menu reaches the unsent lines (TM-2129)', () => {
  it('tells the tablet after the snapshot and after a page with a new price, once a cycle', async () => {
    let told = 0;
    const { db, engine, pages } = await setup(async () => {
      // The page is written first: the tablet reads the new price.
      const [row] = await db.query(`SELECT price FROM menu_item WHERE id = ?`, [PASTOR.id]);
      if (told === 1) expect(Number(row?.price)).toBe(3000);
      told += 1;
    });
    await engine.syncNow();
    expect(told).toBe(1);
    const dearer = { ...PASTOR, price: 3000 as Centavos };
    pages.push(pullOf('11', { menu_items: { upserts: [dearer] } }, true));
    pages.push(pullOf('12', { menu_items: { upserts: [dearer] } }));
    await engine.syncNow();
    expect(told).toBe(2);
  });

  it('says nothing for a cycle with no menu in it', async () => {
    let told = 0;
    const { engine, pages } = await setup(() => {
      told += 1;
      return Promise.resolve();
    });
    await engine.syncNow();
    pages.push(pullOf('11', { menu_items: { upserts: [], deleted_ids: [] } }));
    await engine.syncNow();
    expect(told).toBe(1);
  });

  it('a reprice that fails never stops the sync', async () => {
    const { engine, pages } = await setup(() => Promise.reject(new Error('storage busy')));
    pages.push(pullOf('11', { menu_items: { upserts: [PASTOR] } }));
    await engine.syncNow();
    expect(syncStatus(engine.getState())).not.toBe('failed');
    expect(engine.getState().problem).toBeNull();
  });
});
