import { centavos, type PushResult, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applySnapshot } from './apply';
import { nextCashBatch, settleCash } from './cashOutbox';
import { id, LOCATION_ID, OTHER_LOCATION_ID, snapshotOf, T0 } from './fixtures.testing';

const NOW = Date.parse(T0);

function shift(n: number, more: Partial<Shift> = {}): Shift {
  return {
    id: id(n),
    location_id: LOCATION_ID,
    device_id: id(900),
    business_date: '2026-12-13',
    opened_at: T0,
    opened_by: id(300),
    opening_float: centavos(1000),
    status: 'open',
    close: null,
    updated_at: T0,
    flags: [],
    ...more,
  };
}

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
    // A refused shift is not sent again until it changes.
    expect((await nextCashBatch(db, LOCATION_ID, NOW))?.shifts).toHaveLength(0);
  });
});
