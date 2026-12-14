import type { Order, PushResult } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applyPull, applySnapshot, readCursor } from './apply';
import { LOCATION_ID, order, pullOf, snapshotOf } from './fixtures.testing';
import { nextBatch, settle } from './outbox';
import { readOrder } from './queries';

/**
 * #720: a pull or a snapshot passes over the server's copy of an order this tablet changed and
 * has not pushed, and its cursor moves on. Once the server confirms the push, the next pull
 * starts again from before that page (or a new snapshot is taken), so the server's copy comes
 * the usual way, as it is now. The device never merges copies itself.
 */

const NOW = Date.parse('2026-12-14T18:00:00Z');

async function fresh(): Promise<LocalDb> {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '10' }));
  return db;
}

/** What `orderStore.ts` writes for a change of the device: the order and its pending row. */
async function write(db: LocalDb, doc: Order): Promise<void> {
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO pos_order (id, status, table_id, doc) VALUES (?, ?, ?, ?)`,
      params: [doc.id, doc.status, doc.table_id ?? null, JSON.stringify(doc)],
    },
    {
      sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)
            ON CONFLICT (order_id) DO UPDATE SET rev = rev + 1, refused = NULL`,
      params: [doc.id, NOW],
    },
  ]);
}

const result = (doc: Order, outcome: PushResult['outcome'], extra: Partial<PushResult> = {}) =>
  ({ entity: 'order', id: doc.id, outcome, ...extra }) satisfies PushResult;

/** Pushes what waits and settles it with one answer per order. */
async function push(db: LocalDb, answers: (doc: Order) => PushResult): Promise<void> {
  const batch = await nextBatch(db, LOCATION_ID, NOW);
  if (batch === null) throw new Error('no batch');
  await settle(db, batch, batch.orders.map(answers));
}

const mine = { ...order(1), note: 'mía' } as Order;
/** Another tablet took a payment for it while this one waited. */
const theirs = { ...order(1), note: 'mía', payments: [{ id: 'p-b' }] } as unknown as Order;

describe('a copy the pull passed over comes back once the push is confirmed (#720)', () => {
  it('`unchanged`: the next pull starts from before the page that skipped it', async () => {
    const db = await fresh();
    await write(db, mine);
    await applyPull(db, pullOf('11', { orders: [theirs] }));
    expect(await readOrder(db, mine.id)).toEqual(mine);
    expect(await readCursor(db)).toBe('11');
    await push(db, (doc) => result(doc, 'unchanged'));
    expect(await readCursor(db)).toBe('10');
    await applyPull(db, pullOf('11', { orders: [theirs] }));
    expect(await readOrder(db, mine.id)).toEqual(theirs);
    expect(await readCursor(db)).toBe('11');
  });

  it('an older copy never hides a void this tablet made; the next pull brings the server’s', async () => {
    const db = await fresh();
    const line = { id: 'l-1', name: 'Taco' };
    const voided = {
      ...order(1),
      lines: [{ ...line, void: { at: '2026-12-14T17:59:00Z', reason: 'error' } }],
      updated_at: '2026-12-14T17:59:00Z',
    } as unknown as Order;
    await write(db, voided);
    // The copy the pull skipped is older than the void, yet its clock reads later (another
    // tablet's clock, or a change that does not move `updated_at` here).
    const older = { ...order(1), lines: [line], updated_at: '2026-12-14T18:30:00Z' };
    await applyPull(db, pullOf('11', { orders: [older as unknown as Order] }));
    // A replay: the server had the void already and answers `unchanged`.
    await push(db, (doc) => result(doc, 'unchanged'));
    expect(await readOrder(db, voided.id)).toEqual(voided);
    const server = { ...voided, updated_at: '2026-12-14T18:30:00Z' };
    await applyPull(db, pullOf('12', { orders: [server] }));
    expect(await readOrder(db, voided.id)).toEqual(server);
  });

  it('`merged` after a lost answer (#726): the pull that skipped the merge is asked again', async () => {
    const db = await fresh();
    await write(db, mine);
    // The push was stored as `merged`, its answer was lost, and the pull skipped the merge.
    await applyPull(db, pullOf('11', { orders: [theirs] }));
    await push(db, (doc) => result(doc, 'merged'));
    expect(await readCursor(db)).toBe('10');
  });

  it('goes back to the earliest page that skipped it', async () => {
    const db = await fresh();
    await write(db, mine);
    await applyPull(db, pullOf('11', { orders: [theirs] }, true));
    await applyPull(db, pullOf('12', { orders: [{ ...theirs, note: 'otra' }] }));
    await push(db, (doc) => result(doc, 'unchanged'));
    expect(await readCursor(db)).toBe('10');
  });

  it('once every skipped order is back, a confirmed push leaves the cursor where it is', async () => {
    const db = await fresh();
    await write(db, mine);
    await applyPull(db, pullOf('11', { orders: [theirs] }));
    await push(db, (doc) => result(doc, 'unchanged'));
    expect(await readCursor(db)).toBe('10');
    await applyPull(db, pullOf('11', { orders: [theirs] }));
    await write(db, order(2));
    await push(db, (doc) => result(doc, 'applied'));
    expect(await readCursor(db)).toBe('11');
  });

  it('an order changed while its push was out waits for the push of that change', async () => {
    const db = await fresh();
    await write(db, mine);
    await applyPull(db, pullOf('11', { orders: [theirs] }));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    const again = { ...mine, note: 'mía, otra vez' } as Order;
    await write(db, again);
    await settle(db, batch, [result(mine, 'unchanged')]);
    expect(await readCursor(db)).toBe('11');
    expect(await readOrder(db, mine.id)).toEqual(again);
    await push(db, (doc) => result(doc, 'merged'));
    expect(await readCursor(db)).toBe('10');
  });

  it('a refused order goes back only when a change of it is confirmed', async () => {
    const db = await fresh();
    await write(db, mine);
    await applyPull(db, pullOf('11', { orders: [theirs] }));
    await push(db, (doc) => result(doc, 'rejected', { code: 'invalid' }));
    expect(await readCursor(db)).toBe('11');
    expect(await readOrder(db, mine.id)).toEqual(mine);
    await write(db, { ...mine, note: 'corregida' });
    await push(db, (doc) => result(doc, 'applied'));
    expect(await readCursor(db)).toBe('10');
  });
});

describe('a copy a snapshot passed over comes back with a new snapshot (#720)', () => {
  it('a confirmed push of an order that waited through a snapshot asks for a new one', async () => {
    const db = await fresh();
    await write(db, mine);
    await applySnapshot(db, snapshotOf({ open_orders: [theirs], cursor: '20' }));
    expect(await readOrder(db, mine.id)).toEqual(mine);
    expect(await readCursor(db)).toBe('20');
    await push(db, (doc) => result(doc, 'unchanged'));
    expect(await readCursor(db)).toBeNull();
    // The new snapshot brings the server's copy, and pulls go on from its cursor.
    await applySnapshot(db, snapshotOf({ open_orders: [theirs], cursor: '21' }));
    expect(await readOrder(db, mine.id)).toEqual(theirs);
    expect(await readCursor(db)).toBe('21');
  });

  it('an order still waiting from a snapshot does not turn a pull’s skip into a snapshot', async () => {
    const db = await fresh();
    const stuck = { ...order(2), note: 'rechazada' } as Order;
    await write(db, stuck);
    await push(db, (doc) => result(doc, 'rejected', { code: 'invalid' }));
    await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '20' }));
    await write(db, mine);
    await applyPull(db, pullOf('21', { orders: [theirs] }));
    await push(db, (doc) => result(doc, 'unchanged'));
    expect(await readCursor(db)).toBe('20');
  });
});
