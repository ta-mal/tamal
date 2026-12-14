import type { Order, PushResult } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applyPull, applySnapshot, clearLocal } from './apply';
import { LOCATION_ID, OTHER_LOCATION_ID, order, pullOf, snapshotOf } from './fixtures.testing';
import { forgetBatch, nextBatch, readOutbox, settle } from './outbox';
import { readFloor, readOrder } from './queries';

const NOW = Date.parse('2026-12-13T18:00:00Z');

async function fresh(): Promise<LocalDb> {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_orders: [] }));
  return db;
}

/** What `orderStore.ts` writes for a change of the device: the order and its pending row. */
async function write(db: LocalDb, doc: Order, queuedAt = NOW): Promise<void> {
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO pos_order (id, status, table_id, doc) VALUES (?, ?, ?, ?)`,
      params: [doc.id, doc.status, doc.table_id ?? null, JSON.stringify(doc)],
    },
    {
      sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)
            ON CONFLICT (order_id) DO UPDATE SET rev = rev + 1, refused = NULL`,
      params: [doc.id, queuedAt],
    },
  ]);
}

const pendingIds = async (db: LocalDb) =>
  (await db.query(`SELECT order_id FROM order_pending ORDER BY order_id`)).map((r) => r.order_id);

const result = (doc: Order, outcome: PushResult['outcome'], extra: Partial<PushResult> = {}) =>
  ({ entity: 'order', id: doc.id, outcome, ...extra }) satisfies PushResult;

describe('the next push', () => {
  it('is null when nothing waits', async () => {
    expect(await nextBatch(await fresh(), LOCATION_ID, NOW)).toBeNull();
  });

  it('carries every waiting order, the longest waiting first, under one key', async () => {
    const db = await fresh();
    await write(db, order(1), NOW + 2);
    await write(db, order(2), NOW + 1);
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    expect(batch?.orders.map((o) => o.id)).toEqual([order(2).id, order(1).id]);
    expect(batch?.sent).toEqual([
      { id: order(2).id, rev: 1 },
      { id: order(1).id, rev: 1 },
    ]);
    expect(batch?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(batch?.more).toBe(false);
  });

  it('is the same batch under the same key until it is settled, also after a restart', async () => {
    const db = await fresh();
    await write(db, order(1));
    const first = await nextBatch(db, LOCATION_ID, NOW);
    // A new order waits now, and the app was killed: the same documents go again first.
    await write(db, order(2));
    const again = await nextBatch(db, LOCATION_ID, NOW + 5000);
    expect(again?.key).toBe(first?.key);
    expect(again?.orders.map((o) => o.id)).toEqual([order(1).id]);
    expect(again?.more).toBe(true);
  });

  it('gets a new key when a document it carries changed', async () => {
    const db = await fresh();
    await write(db, order(1));
    const first = await nextBatch(db, LOCATION_ID, NOW);
    await write(db, { ...order(1), note: 'sin cebolla' });
    const again = await nextBatch(db, LOCATION_ID, NOW);
    expect(again?.key).not.toBe(first?.key);
    expect(again?.sent).toEqual([{ id: order(1).id, rev: 2 }]);
  });

  it('holds at most the given number of orders and says more wait', async () => {
    const db = await fresh();
    for (let n = 1; n <= 5; n += 1) await write(db, order(n), NOW + n);
    const batch = await nextBatch(db, LOCATION_ID, NOW, 2);
    expect(batch?.orders).toHaveLength(2);
    expect(batch?.more).toBe(true);
  });

  it('leaves out orders of another location: this tablet cannot push them there', async () => {
    const db = await fresh();
    await write(db, { ...order(1), location_id: OTHER_LOCATION_ID });
    expect(await nextBatch(db, LOCATION_ID, NOW)).toBeNull();
    expect(await readOutbox(db, LOCATION_ID)).toMatchObject({ waiting: 0, elsewhere: 1 });
  });
});

describe('settling what the server answered', () => {
  it('takes off the queue what the server has, and forgets the batch', async () => {
    const db = await fresh();
    await write(db, order(1));
    await write(db, order(2));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    const report = await settle(db, batch, [
      result(order(1), 'applied'),
      result(order(2), 'unchanged'),
    ]);
    expect(report).toEqual({
      confirmed: 2,
      refused: 0,
      misplaced: 0,
      misplacedIds: [],
      wrongDevice: 0,
      unanswered: 0,
      stuck: [],
    });
    expect(await pendingIds(db)).toEqual([]);
    expect(await db.query(`SELECT * FROM push_batch`)).toEqual([]);
  });

  it('keeps an order that changed while its push was on the way', async () => {
    const db = await fresh();
    await write(db, order(1));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await write(db, { ...order(1), note: 'otra' });
    await settle(db, batch, [result(order(1), 'merged')]);
    expect(await pendingIds(db)).toEqual([order(1).id]);
    expect((await nextBatch(db, LOCATION_ID, NOW))?.sent).toEqual([{ id: order(1).id, rev: 2 }]);
  });

  it('keeps what the answer did not mention, and what it mentions but was not sent', async () => {
    const db = await fresh();
    await write(db, order(1));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await write(db, order(2));
    const report = await settle(db, batch, [result(order(2), 'applied')]);
    expect(report).toEqual({
      confirmed: 0,
      refused: 0,
      misplaced: 0,
      misplacedIds: [],
      wrongDevice: 0,
      unanswered: 1,
      stuck: [order(1).id],
    });
    expect(await pendingIds(db)).toEqual([order(1).id, order(2).id].sort());
  });

  it('keeps a refused order on the device, marked, and sends it again only once it changed', async () => {
    const db = await fresh();
    await write(db, order(1));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settle(db, batch, [
      result(order(1), 'rejected', { code: 'invalid', message: 'lines.0.qty' }),
    ]);
    expect(await readOrder(db, order(1).id)).not.toBeNull();
    expect(await readOutbox(db, LOCATION_ID)).toMatchObject({ waiting: 0, refused: 1 });
    expect(await nextBatch(db, LOCATION_ID, NOW)).toBeNull();
    await write(db, { ...order(1), note: 'corregido' });
    expect((await nextBatch(db, LOCATION_ID, NOW))?.sent).toEqual([{ id: order(1).id, rev: 2 }]);
  });

  it('a refusal of the device or the location, or an unknown outcome, leaves it waiting', async () => {
    const db = await fresh();
    await write(db, order(1));
    await write(db, order(2));
    await write(db, order(3));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    const report = await settle(db, batch, [
      result(order(1), 'rejected', { code: 'wrong_location' }),
      result(order(2), 'rejected', { code: 'wrong_device' }),
      result(order(3), 'stored_later' as PushResult['outcome']),
    ]);
    expect(report).toEqual({
      confirmed: 0,
      refused: 0,
      misplaced: 2,
      misplacedIds: [order(1).id, order(2).id],
      wrongDevice: 1,
      unanswered: 1,
      stuck: [order(1).id, order(2).id, order(3).id],
    });
    expect(await readOutbox(db, LOCATION_ID)).toMatchObject({ waiting: 3, refused: 0 });
  });

  it('keeps the server’s words about a refusal, at most 500 characters', async () => {
    const db = await fresh();
    await write(db, order(1));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settle(db, batch, [
      result(order(1), 'rejected', { code: 'invalid', message: 'x'.repeat(2000) }),
    ]);
    const [row] = await db.query(`SELECT refused FROM order_pending`);
    expect(String(row?.refused)).toHaveLength(500);
  });

  it('forgetting the batch keeps its orders, and the next one has a new key', async () => {
    const db = await fresh();
    await write(db, order(1));
    const first = await nextBatch(db, LOCATION_ID, NOW);
    await forgetBatch(db);
    const again = await nextBatch(db, LOCATION_ID, NOW);
    expect(again?.key).not.toBe(first?.key);
    expect(again?.sent).toEqual(first?.sent);
  });
});

describe('what the server sends never replaces what was not pushed', () => {
  it('a pull keeps the device’s copy of an order still waiting', async () => {
    const db = await fresh();
    const mine = { ...order(1), note: 'mía' };
    await write(db, mine);
    await applyPull(db, pullOf('11', { orders: [{ ...order(1), note: 'del servidor' }] }));
    expect(await readOrder(db, mine.id)).toEqual(mine);
  });

  it('the server’s copy a pull had to skip is the device’s once the server says it already holds the push (#720)', async () => {
    const db = await fresh();
    const mine = { ...order(1), note: 'mía' };
    await write(db, mine);
    // Another tablet paid it meanwhile: the pull moves the cursor past that change.
    const theirs = { ...order(1, 'closed'), note: 'del servidor' } as unknown as Order;
    await applyPull(db, pullOf('11', { orders: [theirs] }));
    expect(await readOrder(db, mine.id)).toEqual(mine);
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settle(db, batch, [result(mine, 'unchanged')]);
    expect(await pendingIds(db)).toEqual([]);
    expect(await readOrder(db, mine.id)).toEqual(theirs);
  });

  it('the latest copy the server sent while the order waited is the one kept (#720)', async () => {
    const db = await fresh();
    await write(db, { ...order(1), note: 'mía' });
    await applyPull(db, pullOf('11', { orders: [{ ...order(1), note: 'primera' }] }));
    await applyPull(db, pullOf('12', { orders: [{ ...order(1), note: 'segunda' }] }));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settle(db, batch, [result(order(1), 'unchanged')]);
    expect(await readOrder(db, order(1).id)).toEqual({ ...order(1), note: 'segunda' });
  });

  it('an order that changed while its push was on the way keeps the device’s copy (#720)', async () => {
    const db = await fresh();
    await write(db, { ...order(1), note: 'mía' });
    await applyPull(db, pullOf('11', { orders: [{ ...order(1), note: 'del servidor' }] }));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await write(db, { ...order(1), note: 'mía, otra vez' });
    await settle(db, batch, [result(order(1), 'unchanged')]);
    expect(await readOrder(db, order(1).id)).toEqual({ ...order(1), note: 'mía, otra vez' });
    expect(await pendingIds(db)).toEqual([order(1).id]);
  });

  it('a merged answer leaves the device’s copy for the pull that brings the merge (#720)', async () => {
    const db = await fresh();
    const mine = { ...order(1), note: 'mía' };
    await write(db, mine);
    await applyPull(db, pullOf('11', { orders: [{ ...order(1), note: 'del servidor' }] }));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settle(db, batch, [result(mine, 'merged')]);
    expect(await readOrder(db, mine.id)).toEqual(mine);
    const merged = { ...order(1), note: 'mezcla' };
    await applyPull(db, pullOf('12', { orders: [merged] }));
    expect(await readOrder(db, mine.id)).toEqual(merged);
  });

  it('a snapshot forgets the skipped copy: one that does not bring the order never puts it back (#720)', async () => {
    const db = await fresh();
    const mine = { ...order(1), note: 'mía' };
    await write(db, mine);
    await applyPull(db, pullOf('11', { orders: [{ ...order(1), note: 'vieja' }] }));
    await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '20' }));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settle(db, batch, [result(mine, 'unchanged')]);
    expect(await readOrder(db, mine.id)).toEqual(mine);
  });

  it('a snapshot that brings the order gives the copy to take (#720)', async () => {
    const db = await fresh();
    const mine = { ...order(1), note: 'mía' };
    await write(db, mine);
    await applySnapshot(db, snapshotOf({ open_orders: [{ ...order(1), note: 'del snapshot' }] }));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settle(db, batch, [result(mine, 'unchanged')]);
    expect(await readOrder(db, mine.id)).toEqual({ ...order(1), note: 'del snapshot' });
  });

  it('an older server copy never replaces a device copy that holds a payment it lacks (#720)', async () => {
    const db = await fresh();
    const pay = { id: 'p-1', amount: 5000 };
    const mine = { ...order(1), payments: [pay] } as unknown as Order;
    await write(db, mine);
    await applyPull(db, pullOf('11', { orders: [{ ...order(1), payments: [] }] }));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settle(db, batch, [result(mine, 'unchanged')]);
    expect(await readOrder(db, mine.id)).toEqual(mine);
  });

  it('an older server copy never undoes a void or a reversal the device made (#720)', async () => {
    const db = await fresh();
    const was = { ...order(1), updated_at: '2026-12-14T10:00:00Z' };
    const mine = { ...was, updated_at: '2026-12-14T10:05:00.000-06:00' };
    await write(db, mine);
    await applyPull(db, pullOf('11', { orders: [was] }));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settle(db, batch, [result(mine, 'unchanged')]);
    expect(await readOrder(db, mine.id)).toEqual(mine);
  });

  it('a newer server copy is taken even when written in another offset (#720)', async () => {
    const db = await fresh();
    const mine = { ...order(1), updated_at: '2026-12-14T10:00:00-06:00' };
    await write(db, mine);
    const theirs = { ...order(1, 'closed'), updated_at: '2026-12-14T16:30:00Z' };
    await applyPull(db, pullOf('11', { orders: [theirs] }));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settle(db, batch, [result(mine, 'unchanged')]);
    expect(await readOrder(db, mine.id)).toEqual(theirs);
  });

  it('a skipped copy with no status is not taken (#720)', async () => {
    const db = await fresh();
    const mine = { ...order(1), note: 'mía' };
    await write(db, mine);
    await applyPull(
      db,
      pullOf('11', { orders: [{ ...order(1), status: null } as unknown as Order] }),
    );
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settle(db, batch, [result(mine, 'unchanged')]);
    expect(await readOrder(db, mine.id)).toEqual(mine);
  });

  it('a refused order keeps the device’s copy, whatever the server sent', async () => {
    const db = await fresh();
    const mine = { ...order(1), note: 'mía' };
    await write(db, mine);
    await applyPull(db, pullOf('11', { orders: [{ ...order(1), note: 'del servidor' }] }));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settle(db, batch, [result(mine, 'rejected', { code: 'invalid' })]);
    expect(await readOrder(db, mine.id)).toEqual(mine);
  });

  it('a closed order still waiting is never pruned', async () => {
    const db = await fresh();
    const closed = { ...order(1, 'closed'), payments: [] } as unknown as Order;
    await write(db, closed);
    // The pull that ends with nothing open prunes every closed order it can.
    await applyPull(db, { ...pullOf('11'), server_time: '2027-02-01T00:00:00Z' });
    expect(await readOrder(db, closed.id)).toEqual(closed);
    expect(await pendingIds(db)).toEqual([closed.id]);
  });

  it('a snapshot of another location keeps it, off the new location’s floor', async () => {
    const db = await fresh();
    await write(db, order(1));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    const other = snapshotOf({ open_orders: [] });
    await applySnapshot(db, { ...other, location: { ...other.location, id: OTHER_LOCATION_ID } });
    expect(await readOrder(db, order(1).id)).not.toBeNull();
    expect((await readFloor(db)).elsewhere).toEqual([]);
    expect(await readOutbox(db, OTHER_LOCATION_ID)).toMatchObject({ waiting: 0, elsewhere: 1 });
    // Not pushed from the other location; its batch waits for a pairing back here.
    expect(await nextBatch(db, OTHER_LOCATION_ID, NOW)).toBeNull();
    expect((await nextBatch(db, LOCATION_ID, NOW))?.key).toBe(batch?.key);
  });

  it('forgetting the location keeps it and its batch, and nothing else', async () => {
    const db = await fresh();
    await write(db, order(1));
    const batch = await nextBatch(db, LOCATION_ID, NOW);
    await clearLocal(db);
    expect(await readOrder(db, order(1).id)).not.toBeNull();
    expect((await nextBatch(db, LOCATION_ID, NOW))?.key).toBe(batch?.key);
    for (const table of ['menu_item', 'staff', 'local_state']) {
      expect(await db.query(`SELECT * FROM ${table}`)).toEqual([]);
    }
  });
});

describe('the outbox as a person sees it', () => {
  it('counts what waits and says since when', async () => {
    const db = await fresh();
    await write(db, order(1), NOW - 1000);
    await write(db, order(2), NOW);
    expect(await readOutbox(db, LOCATION_ID)).toEqual({
      waiting: 2,
      refused: 0,
      elsewhere: 0,
      oldestQueuedAt: NOW - 1000,
    });
  });

  it('counts nothing on an empty device', async () => {
    expect(await readOutbox(await fresh(), LOCATION_ID)).toEqual({
      waiting: 0,
      refused: 0,
      elsewhere: 0,
      oldestQueuedAt: null,
    });
  });
});
