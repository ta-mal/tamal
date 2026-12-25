import { type CashMovement, centavos, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot } from './apply';
import { ANA, id, pullOf, shiftOf, snapshotOf, T0 } from './fixtures.testing';
import { readMyShift } from './myShift';
import { readCashDesk } from './shiftStore';

/**
 * #1496 (proposed, recommended default "marcar-y-corregir"), the two gaps of #1487:
 * 1. Two tablets received the same cash of a closed corte before either synced: both drawers
 *    count it, and Caja says so on each receipt until the one without the cash corrects it.
 * 2. A closed shift older than the device keeps closed shifts stays while its left cash is owed,
 *    with the receipts that name it, so her Mi turno keeps the right amount.
 */
const DEVICE = id(900);
const DAY = 24 * 3600 * 1000;
const ago = (days: number) => new Date(Date.parse(T0) - days * DAY).toISOString();

const closedShift = (n: number, at: string, left: number): Shift =>
  shiftOf(n, {
    status: 'closed',
    device_id: id(950),
    business_date: at.slice(0, 10),
    opened_at: at,
    updated_at: at,
    close: {
      at,
      by: id(302),
      counted: [],
      counted_cash: centavos(1000),
      expected_cash: centavos(1000),
      difference: centavos(0),
      ...(left > 0 ? { hand_ins_left: [{ staff_id: ANA.id, amount: centavos(left) }] } : {}),
    },
  });

const LEFT = closedShift(700, ago(1), 3500);
const OPEN = shiftOf(701); // this tablet's open shift
const OTHER = shiftOf(702, { device_id: id(951) }); // another register's

function receipt(n: number, into: Shift, amount: number, from: Shift = LEFT): CashMovement {
  return {
    id: id(n),
    shift_id: into.id,
    kind: 'cash_in',
    amount: centavos(amount),
    reason_code: 'waiter_hand_in',
    from_staff_id: ANA.id,
    from_shift_id: from.id,
    created_at: T0,
    created_by: id(301),
    device_id: into.device_id,
    flags: [],
  };
}

function fix(n: number, of: CashMovement, amount: number): CashMovement {
  return {
    id: id(n),
    shift_id: of.shift_id,
    kind: 'correction',
    amount: centavos(amount),
    reason_code: 'counted_wrong',
    corrects_id: of.id,
    created_at: T0,
    created_by: id(301),
    device_id: of.device_id,
    flags: [],
  };
}

async function deviceWith(left: Shift[], cash: CashMovement[], shifts: Shift[] = [OPEN, OTHER]) {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      staff: [ANA],
      open_orders: [],
      open_shifts: shifts,
      left_shifts: left,
      cash_movements: cash,
    }),
  );
  return db;
}

describe('two drawers received the same cash of a closed corte (#1496 item 1)', () => {
  it('Caja says so on this drawer’s receipt; both drawers count it', async () => {
    const mine = receipt(800, OPEN, 3500);
    const db = await deviceWith([LEFT], [mine, receipt(801, OTHER, 3500)]);
    const desk = await readCashDesk(db, DEVICE);
    expect([...(desk?.receivedTwice ?? [])]).toEqual([mine.id]);
    expect(desk?.expected).toBe(1000 + 3500);
    expect(desk?.leftHandIns).toEqual([]);
  });

  it('a correction to nothing in either drawer clears it in both', async () => {
    const mine = receipt(800, OPEN, 3500);
    const theirs = receipt(801, OTHER, 3500);
    for (const fixed of [fix(802, mine, -3500), fix(802, theirs, -3500)]) {
      const db = await deviceWith([LEFT], [mine, theirs, fixed]);
      expect((await readCashDesk(db, DEVICE))?.receivedTwice.size).toBe(0);
      expect((await readMyShift(db, ANA.id)).toHandInClosed).toBe(0);
    }
  });

  it('receiving what is still owed after a correction is no second receipt', async () => {
    const first = receipt(800, OTHER, 3500);
    const db = await deviceWith([LEFT], [first, fix(801, first, -1500), receipt(802, OPEN, 1500)]);
    expect((await readCashDesk(db, DEVICE))?.receivedTwice.size).toBe(0);
  });

  it('one receipt alone, or another closed shift’s, is no second receipt', async () => {
    const older = closedShift(703, ago(2), 3500);
    const db = await deviceWith(
      [LEFT, older],
      [receipt(800, OPEN, 3500), receipt(801, OTHER, 3500, older)],
    );
    expect((await readCashDesk(db, DEVICE))?.receivedTwice.size).toBe(0);
  });
});

describe('a closed shift whose left cash is still owed stays on the device (#1496 item 2)', () => {
  const OLD = closedShift(710, ago(30), 3500);
  const GONE = closedShift(711, ago(29), 0); // an old register's shift that received some of it

  it('a pull keeps it, and the receipts that name it, past the days a closed shift stays', async () => {
    const part = receipt(810, GONE, 2000, OLD);
    const db = await deviceWith([OLD], [part], [OPEN]);
    await db.batch([
      {
        sql: `INSERT INTO pos_shift (id, status, doc) VALUES (?, 'closed', ?)`,
        params: [GONE.id, JSON.stringify(GONE)],
      },
    ]);
    await applyPull(db, pullOf('11'));
    const kept = await db.query(`SELECT id FROM pos_shift ORDER BY id`);
    expect(kept.map((r) => r.id)).toEqual([OPEN.id, OLD.id]);
    expect((await db.query(`SELECT id FROM pos_cash_movement`)).map((r) => r.id)).toEqual([
      part.id,
    ]);
    expect((await readMyShift(db, ANA.id)).toHandInClosed).toBe(1500);
  });

  it('goes with its receipts once all of it is received', async () => {
    const all = receipt(810, OPEN, 3500, OLD);
    const done = await deviceWith([OLD], [all, fix(811, all, -100)], [OPEN]);
    await applyPull(done, pullOf('11'));
    // 34.00 of 35.00 received: still owed, it stays
    expect((await done.query(`SELECT id FROM pos_shift WHERE id = ?`, [OLD.id])).length).toBe(1);

    const db = await deviceWith([OLD], [all], [OPEN]);
    await applyPull(db, pullOf('11'));
    expect((await db.query(`SELECT id FROM pos_shift WHERE id = ?`, [OLD.id])).length).toBe(0);
    // the receipt is the open shift's own: it stays with it
    expect((await db.query(`SELECT id FROM pos_cash_movement`)).map((r) => r.id)).toEqual([all.id]);
  });

  it('a paid-off shift and the old shift that paid it go together, never owed again', async () => {
    // skeptic round 1: both pass the limit between two pulls (a tablet off overnight)
    const paid = receipt(810, GONE, 3500, OLD);
    const db = await deviceWith([OLD], [paid], [OPEN]);
    await db.batch([
      {
        sql: `INSERT INTO pos_shift (id, status, doc) VALUES (?, 'closed', ?)`,
        params: [GONE.id, JSON.stringify(GONE)],
      },
    ]);
    await applyPull(db, pullOf('11'));
    expect((await db.query(`SELECT id FROM pos_shift ORDER BY id`)).map((r) => r.id)).toEqual([
      OPEN.id,
    ]);
    expect((await db.query(`SELECT id FROM pos_cash_movement`)).length).toBe(0);
    expect((await readMyShift(db, ANA.id)).toHandInClosed).toBe(0);
  });

  it('a receipt kept for it goes when it goes', async () => {
    const part = receipt(810, GONE, 3500, OLD);
    const db = await deviceWith([OLD], [part, fix(811, part, -1500)], [OPEN]);
    await applyPull(db, pullOf('11'));
    expect((await db.query(`SELECT id FROM pos_cash_movement`)).length).toBe(2);
    // the rest received in the open shift: nothing owed, the old shift and its receipts go
    await applyPull(db, pullOf('12', { cash_movements: [receipt(812, OPEN, 1500, OLD)] }));
    expect((await db.query(`SELECT id FROM pos_shift WHERE id = ?`, [OLD.id])).length).toBe(0);
    expect((await db.query(`SELECT id FROM pos_cash_movement`)).map((r) => r.id)).toEqual([
      id(812),
    ]);
  });
});
