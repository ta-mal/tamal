import type { PosSnapshot, PullResponse } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb, SqlStatement } from '../db/types';
import { readHeld } from './apply';
import { LOCATION_ID, OTHER_LOCATION_ID, pullOf, snapshotOf } from './fixtures.testing';
import { createSyncEngine, type SyncApi, syncStatus } from './sync';

/**
 * Un-pairings and pairings that overlap (#675). Every test ends with `within`: a deadlock (a
 * `forget` waiting on a loop whose cycle waits on that `forget`) fails it instead of hanging.
 */

const THIRD_LOCATION_ID = '00000000-0000-4000-8000-00000000000c';

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Still waiting after ${String(ms)} ms: a deadlock.`));
    }, ms);
  });
  return Promise.race([work, late]).finally(() => {
    clearTimeout(timer);
  });
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const isClear = (statements: readonly SqlStatement[]) =>
  statements.length > 0 && statements.every((s) => s.sql.startsWith('DELETE FROM'));

/** The real test database, whose FIRST emptying waits until the test lets it go. */
async function slowFirstClear() {
  const real = openTestDb();
  await migrate(real);
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  const db: LocalDb = {
    engine: real.engine,
    persistent: real.persistent,
    query: (sql, params) => real.query(sql, params),
    async batch(statements) {
      if (first && isClear(statements)) {
        first = false;
        await gate;
      }
      await real.batch(statements);
    },
    close: () => {
      real.close();
    },
  };
  return { db, release };
}

/** A server for one location: its snapshot, then an empty pull. */
function serverFor(locationId: string, cursor: string): SyncApi {
  const snapshot: PosSnapshot = snapshotOf({
    cursor,
    location: { ...snapshotOf().location, id: locationId },
  });
  return {
    snapshot: () => Promise.resolve(snapshot),
    pull: (_location, from) => Promise.resolve(pullOf(from)),
    push: () => Promise.reject(new Error('nothing to push here')),
    pushCash: () => Promise.reject(new Error('nothing to push here')),
  };
}

function engineOn(db: LocalDb) {
  const connectivity = { getState: () => ({ network: 'online', api: 'unknown' }) as const };
  return createSyncEngine({
    db: () => Promise.resolve(db),
    connectivity: { ...connectivity, subscribe: () => () => undefined },
    pollMs: 1_000_000,
  });
}

const run = (locationId: string, cursor: string) => ({
  api: serverFor(locationId, cursor),
  locationId,
  onUnpaired: () => undefined,
});

describe('overlapping un-pairings (#675)', () => {
  it('two un-pairings, then a new pairing: the slow first emptying never wipes its snapshot', async () => {
    const { db, release } = await slowFirstClear();
    const engine = engineOn(db);
    const first = engine.forget();
    const second = engine.forget();
    engine.start(run(OTHER_LOCATION_ID, '7'));
    const synced = engine.syncNow();
    await pause(20);
    release();
    await within(2000, Promise.all([first, second, synced]));
    expect(await readHeld(db)).toEqual({ locationId: OTHER_LOCATION_ID, cursor: '7' });
    expect(syncStatus(engine.getState())).toBe('upToDate');
  });

  it('a second un-pairing while the new pairing waits for the first: no deadlock', async () => {
    const { db, release } = await slowFirstClear();
    const engine = engineOn(db);
    const first = engine.forget();
    engine.start(run(OTHER_LOCATION_ID, '7'));
    const waiting = engine.syncNow(); // its cycle waits for the first emptying
    await pause(0);
    const second = engine.forget(); // the loop it would wait on is the one waiting above
    engine.start(run(THIRD_LOCATION_ID, '9'));
    const latest = engine.syncNow();
    await pause(20);
    release();
    await within(2000, Promise.all([first, waiting, second, latest]));
    expect(await readHeld(db)).toEqual({ locationId: THIRD_LOCATION_ID, cursor: '9' });
    expect(syncStatus(engine.getState())).toBe('upToDate');
  });
});

describe('syncNow while an older run ends (#675)', () => {
  it('resolves after its own run’s cycle, not with the old loop', async () => {
    const db = openTestDb();
    await migrate(db);
    const engine = engineOn(db);
    let release: (page: PullResponse) => void = () => undefined;
    engine.start({
      ...run(LOCATION_ID, '10'),
      api: {
        snapshot: () => Promise.resolve(snapshotOf()),
        pull: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
        push: () => Promise.reject(new Error('nothing to push here')),
        pushCash: () => Promise.reject(new Error('nothing to push here')),
      },
    });
    const old = engine.syncNow();
    await pause(0);
    const forgotten = engine.forget();
    engine.start(run(OTHER_LOCATION_ID, '7'));
    const mine = engine.syncNow();
    release(pullOf('11'));
    await within(2000, mine);
    expect(await readHeld(db)).toEqual({ locationId: OTHER_LOCATION_ID, cursor: '7' });
    await within(2000, Promise.all([old, forgotten]));
  });
});
