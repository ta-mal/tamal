import { ApiError, type ApiClient, type Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applySnapshot } from './apply';
import { LOCATION_ID, order, pullOf, snapshotOf } from './fixtures.testing';
import { createSyncEngine, syncApiOf } from './sync';

/**
 * #1927 (proposed, "tablets-al-dia"; contract section 9 since v0.47.0): every pull tells the
 * server what this tablet has not sent yet (`outbox_count`, and `outbox_oldest_at` when it is
 * not 0), so a manager on another tablet sees "1 tablet sin subir ventas" at closing. Sent on the
 * app's real client call (`syncApiOf`), answered here without HTTP.
 */

const DEVICE = '00000000-0000-4000-8000-000000000901';
const QUEUED = Date.parse('2026-12-28T00:30:00Z');

type Query = Record<string, string | number | undefined>;

async function setup(fails: boolean) {
  const db: LocalDb = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_orders: [] }));
  const pulls: Query[] = [];
  const api = {
    call: (name: string, args: { query?: Query }) => {
      if (name === 'pullPosChanges') {
        pulls.push(args.query ?? {});
        return Promise.resolve(pullOf(String(args.query?.cursor ?? '0')));
      }
      if (name === 'pushPosChanges' && fails) {
        const error = { operation: name, code: 'internal', status: 500, message: 'e2e' };
        return Promise.reject(new ApiError({ ...error, messageEs: 'e2e' } as never));
      }
      return Promise.reject(new Error(`no answer: ${name}`));
    },
  } as unknown as ApiClient;
  const engine = createSyncEngine({
    db: () => Promise.resolve(db),
    connectivity: {
      getState: () => ({ network: 'online', api: 'unknown' }) as const,
      subscribe: () => () => undefined,
    },
    pollMs: 1_000_000,
  });
  engine.start({
    api: syncApiOf(api, DEVICE),
    locationId: LOCATION_ID,
    onUnpaired: () => undefined,
  });
  return { db, engine, pulls };
}

async function sell(db: LocalDb, doc: Order): Promise<void> {
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO pos_order (id, status, table_id, doc) VALUES (?, ?, ?, ?)`,
      params: [doc.id, doc.status, doc.table_id ?? null, JSON.stringify(doc)],
    },
    {
      sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)`,
      params: [doc.id, QUEUED],
    },
  ]);
}

describe('what a pull says of the outbox (#1927)', () => {
  it('says 0 when nothing waits', async () => {
    const { engine, pulls } = await setup(false);
    await engine.syncNow();
    expect(pulls.length).toBeGreaterThan(0);
    expect(pulls.at(-1)).toMatchObject({ location_id: LOCATION_ID, outbox_count: 0 });
    expect(pulls.at(-1)).not.toHaveProperty('outbox_oldest_at');
  });

  it('says how many wait, and since when, while the push does not get through', async () => {
    const { db, engine, pulls } = await setup(true);
    await sell(db, order(1));
    await engine.syncNow();
    expect(pulls.at(-1)).toMatchObject({
      outbox_count: 1,
      outbox_oldest_at: new Date(QUEUED).toISOString(),
    });
  });
});
