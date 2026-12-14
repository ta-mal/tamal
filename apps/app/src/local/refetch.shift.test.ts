import { centavos, type Order, type PushResult, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applyPull, applySnapshot, readCursor } from './apply';
import { nextCashBatch, settleCash } from './cashOutbox';
import { LOCATION_ID, order, pullOf, shiftOf, snapshotOf } from './fixtures.testing';
import { nextBatch, settle } from './outbox';
import { readOrder } from './queries';

/**
 * #734, the twin of #720 for cash shifts: a pull or a snapshot passes over the server's copy of
 * a shift this tablet opened or closed and has not pushed (`shift_pending`), and its cursor
 * moves on. Once the server confirms the cash push and wrote nothing newer, the next pull starts
 * again from before that page (or a new snapshot is taken), so a change made elsewhere comes.
 */

const NOW = Date.parse('2026-12-14T18:00:00Z');

async function fresh(): Promise<LocalDb> {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '10' }));
  return db;
}

/** What `shiftStore.ts` writes for a change of the device: the shift and its pending row. */
async function writeShift(db: LocalDb, doc: Shift): Promise<void> {
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO pos_shift (id, status, doc) VALUES (?, ?, ?)`,
      params: [doc.id, doc.status, JSON.stringify(doc)],
    },
    {
      sql: `INSERT INTO shift_pending (shift_id, rev, queued_at) VALUES (?, 1, ?)
            ON CONFLICT (shift_id) DO UPDATE SET rev = rev + 1, refused = NULL`,
      params: [doc.id, NOW],
    },
  ]);
}

/** What `orderStore.ts` writes for a change of the device. */
async function writeOrder(db: LocalDb, doc: Order): Promise<void> {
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

async function readShift(db: LocalDb, shiftId: string): Promise<Shift | null> {
  const [row] = await db.query(`SELECT doc FROM pos_shift WHERE id = ?`, [shiftId]);
  return row === undefined ? null : (JSON.parse(String(row.doc)) as Shift);
}

const answer = (id: string, outcome: PushResult['outcome'], extra: Partial<PushResult> = {}) =>
  ({ entity: 'shift', id, outcome, ...extra }) satisfies PushResult;

/** Pushes the cash that waits and settles it with one answer per shift. */
async function pushCash(db: LocalDb, outcome: (s: Shift) => PushResult): Promise<void> {
  const batch = await nextCashBatch(db, LOCATION_ID, NOW);
  if (batch === null) throw new Error('no cash batch');
  await settleCash(db, batch, batch.shifts.map(outcome));
}

async function pushOrders(db: LocalDb, outcome: PushResult['outcome']): Promise<void> {
  const batch = await nextBatch(db, LOCATION_ID, NOW);
  if (batch === null) throw new Error('no batch');
  await settle(
    db,
    batch,
    batch.orders.map((doc) => ({ entity: 'order', id: doc.id, outcome })),
  );
}

/** This tablet closed its shift and has not pushed the close. */
const closed = shiftOf(700, {
  status: 'closed',
  updated_at: '2026-12-14T17:00:00Z',
  close: {
    at: '2026-12-14T17:00:00Z',
    by: shiftOf(700).opened_by,
    counted: [],
    counted_cash: centavos(1000),
    expected_cash: centavos(1000),
    difference: centavos(0),
  },
});
/** The manager corrected the count from the back office: the server's copy holds the recount. */
const corrected = {
  ...closed,
  recount: { counted_cash: 900, by: shiftOf(1).id, at: '2026-12-14T17:30:00Z' },
} as unknown as Shift;

describe('a shift copy the pull passed over comes back once the cash push is confirmed (#734)', () => {
  it('`unchanged`: a recount made elsewhere is not hidden; the next pull starts before it', async () => {
    const db = await fresh();
    await writeShift(db, closed);
    await applyPull(db, pullOf('11', { shifts: [corrected] }));
    expect(await readShift(db, closed.id)).toEqual(closed);
    await pushCash(db, (s) => answer(s.id, 'unchanged'));
    expect(await readCursor(db)).toBe('10');
    await applyPull(db, pullOf('11', { shifts: [corrected] }));
    expect(await readShift(db, closed.id)).toEqual(corrected);
    expect(await readCursor(db)).toBe('11');
  });

  it('`merged` after a lost answer: the pull that skipped the copy is asked again', async () => {
    const db = await fresh();
    await writeShift(db, closed);
    const batch = await nextCashBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no cash batch');
    await applyPull(db, pullOf('11', { shifts: [corrected] }));
    await settleCash(db, batch, [answer(closed.id, 'merged')]);
    expect(await readCursor(db)).toBe('10');
  });

  it('`applied` for a push built after the skip writes a newer copy: only `unchanged` goes back', async () => {
    const db = await fresh();
    await writeShift(db, closed);
    await applyPull(db, pullOf('11', { shifts: [corrected] }));
    await pushCash(db, (s) => answer(s.id, 'applied'));
    expect(await readCursor(db)).toBe('11');
    await applyPull(db, pullOf('12'));
    // Another shift is skipped later, and its push is a replay of what the server holds.
    const other = shiftOf(701);
    await writeShift(db, other);
    await applyPull(
      db,
      pullOf('13', { shifts: [{ ...other, updated_at: '2026-12-14T18:30:00Z' }] }),
    );
    await pushCash(db, (s) => answer(s.id, 'unchanged'));
    expect(await readCursor(db)).toBe('12');
  });

  it('a refused, misplaced or unanswered shift does not hold the place to go back to', async () => {
    for (const reply of ['invalid', 'wrong_device', 'none'] as const) {
      const db = await fresh();
      await writeShift(db, closed);
      await applyPull(db, pullOf('11', { shifts: [corrected] }));
      const lost = await nextCashBatch(db, LOCATION_ID, NOW);
      if (lost === null) throw new Error('no cash batch');
      await settleCash(
        db,
        lost,
        reply === 'none' ? [] : [answer(closed.id, 'rejected', { code: reply })],
      );
      // Another shift is skipped later and confirmed: it goes back to its own page only.
      const other = shiftOf(701);
      await writeShift(db, other);
      await applyPull(
        db,
        pullOf('12', { shifts: [{ ...other, updated_at: '2026-12-14T18:30:00Z' }] }),
      );
      const batch = await nextCashBatch(db, LOCATION_ID, NOW);
      if (batch === null) throw new Error('no cash batch');
      await settleCash(db, batch, [answer(other.id, 'unchanged')]);
      expect(await readCursor(db)).toBe('11');
    }
  });
});

describe('orders and shifts share the place to go back to (#720, #734)', () => {
  /** Another tablet voided a line of this order while this one had an unsent change of it. */
  const mine = { ...order(1), note: 'mía' } as Order;
  const voided = {
    ...mine,
    lines: [{ id: 'l-1', name: 'Taco', void: { at: '2026-12-14T17:59:00Z', reason: 'error' } }],
  } as unknown as Order;

  it('a confirmed cash push keeps the place a waiting order needs: the void is not hidden', async () => {
    const db = await fresh();
    await writeOrder(db, mine);
    await applyPull(db, pullOf('11', { orders: [voided] }));
    await writeShift(db, closed);
    await applyPull(db, pullOf('12', { shifts: [corrected] }));
    await pushCash(db, (s) => answer(s.id, 'unchanged'));
    expect(await readCursor(db)).toBe('10');
    await pushOrders(db, 'unchanged');
    expect(await readCursor(db)).toBe('10');
    await applyPull(db, pullOf('12', { orders: [voided], shifts: [corrected] }));
    expect(await readOrder(db, mine.id)).toEqual(voided);
    expect(await readShift(db, closed.id)).toEqual(corrected);
  });

  it('a confirmed order push keeps the place a waiting shift needs', async () => {
    const db = await fresh();
    await writeShift(db, closed);
    await writeOrder(db, mine);
    await applyPull(db, pullOf('11', { orders: [voided], shifts: [corrected] }));
    await pushOrders(db, 'applied');
    expect(await readCursor(db)).toBe('11');
    await pushCash(db, (s) => answer(s.id, 'unchanged'));
    expect(await readCursor(db)).toBe('10');
  });
});

describe('a shift copy a snapshot passed over comes back with a new snapshot (#734)', () => {
  it('a confirmed push of a shift that waited through a snapshot asks for a new one', async () => {
    const db = await fresh();
    await writeShift(db, closed);
    await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '20' }));
    expect(await readShift(db, closed.id)).toEqual(closed);
    await pushCash(db, (s) => answer(s.id, 'unchanged'));
    expect(await readCursor(db)).toBeNull();
  });

  it('a snapshot taken while the cash push was out asks for another after a replayed answer', async () => {
    const db = await fresh();
    await writeShift(db, closed);
    const batch = await nextCashBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no cash batch');
    await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '20' }));
    await settleCash(db, batch, [answer(closed.id, 'merged')]);
    expect(await readCursor(db)).toBeNull();
  });

  it('a change made while a snapshot was out is pushed as usual: only a replay asks again', async () => {
    const db = await fresh();
    await writeShift(db, closed);
    await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '20' }));
    await pushCash(db, (s) => answer(s.id, 'applied'));
    expect(await readCursor(db)).toBe('20');
    const other = shiftOf(701);
    await writeShift(db, other);
    await applySnapshot(db, snapshotOf({ open_orders: [], cursor: '21' }));
    await pushCash(db, (s) => answer(s.id, 'unchanged'));
    expect(await readCursor(db)).toBeNull();
  });
});
