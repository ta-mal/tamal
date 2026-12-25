import type { PushResult, Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applySnapshot } from './apply';
import { nextCashBatch, settleCash } from './cashOutbox';
import {
  id,
  LOCATION_ID,
  OTHER_LOCATION_ID,
  shiftOf as shift,
  snapshotOf,
  T0,
} from './fixtures.testing';

const NOW = Date.parse(T0);

async function base(): Promise<LocalDb> {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_orders: [] }));
  return db;
}

async function queueShift(db: LocalDb, s: Shift, rev = 1) {
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO pos_shift (id, status, doc) VALUES (?, ?, ?)`,
      params: [s.id, s.status, JSON.stringify(s)],
    },
    {
      sql: `INSERT OR REPLACE INTO shift_pending (shift_id, rev, queued_at) VALUES (?, ?, ?)`,
      params: [s.id, rev, NOW],
    },
  ]);
}

async function queueMovement(db: LocalDb, n: number, shiftId: string) {
  const doc = { id: id(n), shift_id: shiftId, kind: 'cash_in', amount: 500 };
  await db.batch([
    {
      sql: `INSERT INTO pos_cash_movement (id, shift_id, doc) VALUES (?, ?, ?)`,
      params: [doc.id, shiftId, JSON.stringify(doc)],
    },
    {
      sql: `INSERT INTO cash_pending (movement_id, queued_at) VALUES (?, ?)`,
      params: [doc.id, NOW],
    },
  ]);
}

const applied = (entity: PushResult['entity'], docId: string): PushResult => ({
  entity,
  id: docId,
  outcome: 'applied',
});
const count = async (db: LocalDb, table: string) =>
  Number((await db.query(`SELECT COUNT(*) AS n FROM ${table}`))[0]?.n);

describe('the cash outbox', () => {
  it('hands out nothing when nothing waits', async () => {
    expect(await nextCashBatch(await base(), LOCATION_ID, NOW)).toBeNull();
  });

  it('carries the waiting shifts and movements, and a repeat gets the same key', async () => {
    const db = await base();
    await queueShift(db, shift(700));
    await queueMovement(db, 800, id(700));
    const batch = await nextCashBatch(db, LOCATION_ID, NOW);
    expect(batch?.shifts.map((s) => s.id)).toEqual([id(700)]);
    expect(batch?.movements.map((m) => m.id)).toEqual([id(800)]);
    const again = await nextCashBatch(db, LOCATION_ID, NOW + 5000);
    expect(again?.key).toBe(batch?.key);
  });

  it('a shift that changed since gets a new key (the close goes under its own)', async () => {
    const db = await base();
    await queueShift(db, shift(700));
    const first = await nextCashBatch(db, LOCATION_ID, NOW);
    await queueShift(db, shift(700, { updated_at: '2026-12-13T19:00:00Z' }), 2);
    const second = await nextCashBatch(db, LOCATION_ID, NOW);
    expect(second?.key).not.toBe(first?.key);
  });

  it('leaves the shifts of another location where they are', async () => {
    const db = await base();
    await queueShift(db, shift(700, { location_id: OTHER_LOCATION_ID }));
    expect(await nextCashBatch(db, LOCATION_ID, NOW)).toBeNull();
  });

  it('confirms what the server has, and keeps a shift that changed while its push was on the way', async () => {
    const db = await base();
    await queueShift(db, shift(700));
    await queueMovement(db, 800, id(700));
    const batch = await nextCashBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await queueShift(db, shift(700, { updated_at: '2026-12-13T19:00:00Z' }), 2);
    const report = await settleCash(db, batch, [
      applied('shift', id(700)),
      applied('cash_movement', id(800)),
    ]);
    expect(report.confirmed).toBe(2);
    expect(await count(db, 'cash_pending')).toBe(0);
    expect(await count(db, 'shift_pending')).toBe(1); // rev 2 was not sent
    expect(await count(db, 'cash_batch')).toBe(0);
  });

  it('keeps the flags the server gave a movement, a retry’s `unchanged` too (#1502)', async () => {
    const db = await base();
    await queueShift(db, shift(700));
    await queueMovement(db, 800, id(700));
    await queueMovement(db, 801, id(700));
    const batch = await nextCashBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settleCash(db, batch, [
      applied('shift', id(700)),
      { ...applied('cash_movement', id(800)), flags: ['permission_missing'] },
      {
        ...applied('cash_movement', id(801)),
        outcome: 'unchanged',
        flags: ['identity_unverified'],
      },
    ]);
    const flagsOf = async (n: number) =>
      JSON.parse(
        String(
          (
            await db.query(
              `SELECT json_extract(doc, '$.flags') AS f FROM pos_cash_movement WHERE id = ?`,
              [id(n)],
            )
          )[0]?.f,
        ),
      ) as unknown;
    expect(await flagsOf(800)).toEqual(['permission_missing']);
    expect(await flagsOf(801)).toEqual(['identity_unverified']);
  });

  it('marks what the server rejected and keeps what it refused for the device or location waiting', async () => {
    const db = await base();
    await queueShift(db, shift(700));
    await queueMovement(db, 800, id(700));
    const batch = await nextCashBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    const report = await settleCash(db, batch, [
      { entity: 'shift', id: id(700), outcome: 'rejected', code: 'invalid', message: 'bad' },
      { entity: 'cash_movement', id: id(800), outcome: 'rejected', code: 'wrong_device' },
    ]);
    expect(report).toMatchObject({ refused: 1, misplaced: 1 });
    const [mark] = await db.query(`SELECT refused FROM shift_pending`);
    expect(String(mark?.refused)).toContain('invalid');
    const [waiting] = await db.query(`SELECT refused FROM cash_pending`);
    expect(waiting?.refused).toBeNull();
    // A misplaced shift waits, and says why, so a recount does not say "wait" for ever (#1019).
    await queueShift(db, shift(701));
    const second = await nextCashBatch(db, LOCATION_ID, NOW);
    if (second === null) throw new Error('no batch');
    await settleCash(db, second, [
      { entity: 'shift', id: id(701), outcome: 'rejected', code: 'wrong_location' },
    ]);
    const [placed] = await db.query(
      `SELECT refused, misplaced FROM shift_pending WHERE shift_id = ?`,
      [id(701)],
    );
    expect(placed).toMatchObject({ refused: null, misplaced: 'wrong_location' });
    // A refused shift is not sent again until it changes; the misplaced one is.
    expect((await nextCashBatch(db, LOCATION_ID, NOW))?.shifts.map((s) => s.id)).toEqual([id(701)]);
  });
});

describe('a stale shift (#763)', () => {
  // A shift held as open and named by a waiting movement, then passed over by a snapshot: stale.
  async function staleWith(movements: number[]): Promise<LocalDb> {
    const db = await base();
    const s = shift(700);
    await db.batch([
      {
        sql: `INSERT INTO pos_shift (id, status, doc) VALUES (?, 'open', ?)`,
        params: [s.id, JSON.stringify(s)],
      },
    ]);
    for (const n of movements) await queueMovement(db, n, s.id);
    await applySnapshot(db, snapshotOf({ open_orders: [] }));
    const [row] = await db.query(`SELECT status FROM pos_shift WHERE id = ?`, [s.id]);
    expect(row?.status).toBe('stale');
    return db;
  }

  it('goes with its movements once the cash push confirms them', async () => {
    const db = await staleWith([800, 801]);
    const batch = await nextCashBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settleCash(db, batch, [
      applied('cash_movement', id(800)),
      applied('cash_movement', id(801)),
    ]);
    expect(await count(db, 'pos_shift')).toBe(0);
    expect(await count(db, 'pos_cash_movement')).toBe(0);
  });

  it('stays while one movement is unpushed, refused or unanswered', async () => {
    const db = await staleWith([800, 801]);
    const batch = await nextCashBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settleCash(db, batch, [applied('cash_movement', id(800))]);
    expect(await count(db, 'pos_shift')).toBe(1);
    expect(await count(db, 'pos_cash_movement')).toBe(2);
    await settleCash(db, batch, [
      { entity: 'cash_movement', id: id(801), outcome: 'rejected', code: 'invalid' },
    ]);
    expect(await count(db, 'pos_shift')).toBe(1);
    expect(await count(db, 'cash_pending')).toBe(1);
  });

  it('keeps its receipt of a held shift’s cash, and its correction, when it goes (#1511)', async () => {
    const db = await staleWith([800]);
    const held = shift(710);
    const got = {
      ...{ id: id(802), shift_id: id(700), kind: 'cash_in', amount: 500 },
      ...{ from_staff_id: id(900), from_shift_id: held.id, covers_payment_ids: [id(901)] },
    };
    const fix = {
      id: id(803),
      shift_id: id(700),
      kind: 'cash_in',
      amount: -100,
      corrects_id: got.id,
    };
    await db.batch([
      {
        sql: `INSERT INTO pos_shift (id, status, doc) VALUES (?, 'open', ?)`,
        params: [held.id, JSON.stringify(held)],
      },
      ...[got, fix].map((m) => ({
        sql: `INSERT INTO pos_cash_movement (id, shift_id, doc) VALUES (?, ?, ?)`,
        params: [m.id, m.shift_id, JSON.stringify(m)],
      })),
    ]);
    const batch = await nextCashBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settleCash(db, batch, [applied('cash_movement', id(800))]);
    const left = await db.query(`SELECT id FROM pos_cash_movement ORDER BY id`);
    expect(left.map((r) => r.id)).toEqual([id(802), id(803)]);
    expect((await db.query(`SELECT id FROM pos_shift`)).map((r) => r.id)).toEqual([held.id]);
  });

  it('stays while an order the device keeps has a payment into it', async () => {
    const db = await staleWith([800]);
    const doc = { id: id(520), status: 'closed', payments: [{ shift_id: id(700) }] };
    await db.batch([
      {
        sql: `INSERT INTO pos_order (id, status, doc) VALUES (?, 'closed', ?)`,
        params: [id(520), JSON.stringify(doc)],
      },
    ]);
    const batch = await nextCashBatch(db, LOCATION_ID, NOW);
    if (batch === null) throw new Error('no batch');
    await settleCash(db, batch, [applied('cash_movement', id(800))]);
    expect(await count(db, 'pos_shift')).toBe(1);
  });
});
