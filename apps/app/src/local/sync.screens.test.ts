import type { ApiClient } from '@tamal/api-client';
import { afterEach, describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { LOCATION_ID, pullOf, snapshotOf } from './fixtures.testing';
import { resetServerClock } from './serverClock';
import { resetScreens, screenReaches, showStation } from './stationScreens';
import { createSyncEngine, syncApiOf } from './sync';

/**
 * TM-2116 (skeptic review r1): the engine on the app's real client calls (`syncApiOf`): a pull
 * names the station the Cocina screen shows, each page's `station_screens` is kept, and
 * `forget()` drops them.
 */

const DEVICE = '00000000-0000-4000-8000-000000000901';
const STATION = '00000000-0000-4000-8000-0000000005a1';

async function engineOn() {
  const db: LocalDb = openTestDb();
  await migrate(db);
  const connectivity = { getState: () => ({ network: 'online', api: 'unknown' }) as const };
  return createSyncEngine({
    db: () => Promise.resolve(db),
    connectivity: { ...connectivity, subscribe: () => () => undefined },
    pollMs: 1_000_000,
  });
}

afterEach(() => {
  showStation(null);
  resetScreens();
  resetServerClock();
});

describe('the Cocina screens in the sync (TM-2116)', () => {
  it('a pull names the shown station, keeps the screens it hears, and forget() drops them', async () => {
    const asked: Record<string, unknown>[] = [];
    const now = new Date().toISOString();
    const client = {
      call: (name: string, options: { query?: Record<string, unknown> }) => {
        if (name === 'getPosSnapshot') return Promise.resolve(snapshotOf({ generated_at: now }));
        if (name === 'pullPosChanges') {
          asked.push(options.query ?? {});
          return Promise.resolve({
            ...pullOf('11'),
            server_time: now,
            station_screens: [{ station_id: STATION, seen_at: now }],
          });
        }
        return Promise.reject(new Error(`no answer: ${name}`));
      },
    } as unknown as ApiClient;
    showStation(STATION);
    const engine = await engineOn();
    engine.start({
      api: syncApiOf(client, DEVICE),
      locationId: LOCATION_ID,
      onUnpaired: () => undefined,
    });
    await engine.syncNow();
    expect(asked.at(-1)).toMatchObject({ screen_station_id: STATION });
    const station = { id: STATION, receives_on_screen: true };
    expect(screenReaches(station, true)).toBe(true);

    showStation(null);
    await engine.syncNow();
    expect(asked.at(-1)).not.toHaveProperty('screen_station_id');

    await engine.forget();
    expect(screenReaches(station, true)).toBe(false);
  });
});
