import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot } from './apply';
import { id, order, pullOf, snapshotOf } from './fixtures.testing';

/**
 * #1268: a bill another tablet folded away keeps the dishes this tablet put on it, so the device
 * must not prune it from its database until those dishes have moved on.
 */

const folded = (n: number, into: number, lines: object[]): Order =>
  ({
    ...order(n, 'cancelled'),
    merged_into_order_id: id(into),
    lines,
  }) as unknown as Order;

describe('a cancelled bill that was folded away is kept while dishes stand on it (#1268)', () => {
  it('prunes it once every dish on it is voided, never before', async () => {
    const db = openTestDb();
    await migrate(db);
    await applySnapshot(db, snapshotOf());
    const standing = { id: id(9001), void: null, superseded_by: null };
    const voided = { id: id(9002), void: { reason_code: 'merged' }, superseded_by: null };
    await applyPull(
      db,
      pullOf('11', {
        orders: [
          folded(520, 521, [voided, standing]), // a dish stands on it: kept for its maker
          folded(522, 521, [voided]), // all moved: pruned
          order(523, 'cancelled'), // cancelled, not a fold: pruned
        ],
      }),
    );
    const kept = async () =>
      (await db.query(`SELECT id FROM pos_order ORDER BY id`)).map((r) => r.id);
    expect(await kept()).toEqual([500, 520].map((n) => order(n).id));
    // The dishes moved on: the next page prunes it.
    await applyPull(
      db,
      pullOf('12', { orders: [folded(520, 521, [voided, { ...standing, void: {} }])] }),
    );
    expect(await kept()).toEqual([order(500).id]);
  });
});
