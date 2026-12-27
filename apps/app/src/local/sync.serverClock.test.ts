import type { ApiClient, PullResponse } from '@tamal/api-client';
import { afterEach, describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { LOCATION_ID, pullOf, snapshotOf } from './fixtures.testing';
import { onServerClock, resetServerClock, serverClockKnown } from './serverClock';
import { createSyncEngine, syncApiOf } from './sync';

/**
 * #1776 (review of #1770): the answers that set the tablet's estimate of the server's clock.
 * - A snapshot says when the server made it (`generated_at`): after a reload, Caja is on the
 *   server's clock from the first answer, not from the first pull page.
 * - An answer of a run that `forget()` ended sets nothing: the clock it reset stays reset.
 * The engine runs on the app's real client calls (`syncApiOf`), answered here without HTTP.
 */

const HOUR = 3_600_000;
const DEVICE = '00000000-0000-4000-8000-000000000900';

/** The app's client with the answers given: anything else fails as a server error. */
function clientWith(answers: Record<string, () => Promise<unknown>>): ApiClient {
  return {
    call: (name: string) => answers[name]?.() ?? Promise.reject(new Error(`no answer: ${name}`)),
  } as unknown as ApiClient;
}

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
  resetServerClock();
});

describe("the answers that set the server's clock (#1776)", () => {
  it('the snapshot’s generated_at sets it, before any pull page arrives', async () => {
    const serverNow = new Date(Date.now() + 2 * HOUR).toISOString();
    const engine = await engineOn();
    engine.start({
      api: syncApiOf(
        clientWith({
          getPosSnapshot: () => Promise.resolve(snapshotOf({ generated_at: serverNow })),
          // the first pull fails: only the snapshot answered
          pullPosChanges: () => Promise.reject(new Error('the pull fails')),
        }),
        DEVICE,
      ),
      locationId: LOCATION_ID,
      onUnpaired: () => undefined,
    });
    await engine.syncNow();
    expect(engine.getState().hasSnapshot).toBe(true);
    expect(serverClockKnown()).toBe(true);
    expect(Math.abs(onServerClock(Date.now()) - Date.parse(serverNow))).toBeLessThan(60_000);
  });

  it('a pull page that arrives after forget() leaves the reset clock alone', async () => {
    let answer: (page: PullResponse) => void = () => undefined;
    let asked: () => void = () => undefined;
    const pullAsked = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const engine = await engineOn();
    engine.start({
      api: syncApiOf(
        clientWith({
          getPosSnapshot: () => Promise.resolve(snapshotOf({ generated_at: 'not yet' })),
          pullPosChanges: () =>
            new Promise<PullResponse>((resolve) => {
              answer = resolve;
              asked();
            }),
        }),
        DEVICE,
      ),
      locationId: LOCATION_ID,
      onUnpaired: () => undefined,
    });
    const cycle = engine.syncNow();
    await pullAsked; // the pull is on its way (skeptic review r1: never a guessed pause)
    const forgotten = engine.forget();
    answer({ ...pullOf('11'), server_time: new Date(Date.now() + HOUR).toISOString() });
    await Promise.all([cycle, forgotten]);
    expect(serverClockKnown()).toBe(false);
    expect(onServerClock(1000)).toBe(1000);
  });
});
