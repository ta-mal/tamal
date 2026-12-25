import { type CashMovement, centavos, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot } from './apply';
import { leftPending } from './handIn';
import { ANA, id, pullOf, shiftOf, snapshotOf, T0 } from './fixtures.testing';
import { readMyShift } from './myShift';
import { readCashDesk } from './shiftStore';

/**
 * #1521 (proposed, recommended default "como-el-corte"): a shift closed before another open
 * shift's receipt of Ana's cash reached the closing tablet left that cash with her. The close
 * lists her payments with their worth (`HandInLeft.payments`), so Caja, her Mi turno and the
 * pruning read what is left as the corte reads it now (`leftByClose`): a late receipt takes off
 * at most the worth of the payments it covers, and a correction that lowers one puts it back.
 * Ana holds P1 = 100.00 and P2 = 50.00; another drawer received P1 with 120.00.
 */
const DEVICE = id(900);
const DAY = 24 * 3600 * 1000;
const ago = (days: number) => new Date(Date.parse(T0) - days * DAY).toISOString();
const P1 = id(601);
const P2 = id(602);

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
      hand_ins_left: [
        {
          staff_id: ANA.id,
          amount: centavos(left),
          payments: [
            { payment_id: P1, amount: centavos(10000) },
            { payment_id: P2, amount: centavos(5000) },
          ],
          short: centavos(0),
          spare: centavos(0),
        },
      ],
    },
  });

const OPEN = shiftOf(701); // this tablet's open shift
const OTHER = shiftOf(702, { device_id: id(951) }); // the drawer that received P1

function cross(n: number, from: Shift, amount = 12000): CashMovement {
  return {
    id: id(n),
    shift_id: OTHER.id,
    kind: 'cash_in',
    amount: centavos(amount),
    reason_code: 'waiter_hand_in',
    from_staff_id: ANA.id,
    from_shift_id: from.id,
    covers_payment_ids: [P1],
    created_at: T0,
    created_by: id(302),
    device_id: OTHER.device_id,
    flags: [],
  };
}

function left(n: number, from: Shift, amount: number): CashMovement {
  return {
    id: id(n),
    shift_id: OPEN.id,
    kind: 'cash_in',
    amount: centavos(amount),
    reason_code: 'waiter_hand_in',
    from_staff_id: ANA.id,
    from_shift_id: from.id,
    created_at: T0,
    created_by: id(302),
    device_id: OPEN.device_id,
    flags: [],
  };
}

function fix(
  n: number,
  of: CashMovement,
  amount: number,
  flags: NonNullable<CashMovement['flags']> = [],
): CashMovement {
  return {
    id: id(n),
    shift_id: of.shift_id,
    kind: 'correction',
    amount: centavos(amount),
    reason_code: 'counted_wrong',
    corrects_id: of.id,
    created_at: T0,
    created_by: id(302),
    device_id: of.device_id,
    flags,
  };
}

async function deviceWith(closed: Shift[], cash: CashMovement[]) {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      staff: [ANA],
      open_orders: [],
      open_shifts: [OPEN, OTHER],
      left_shifts: closed,
      cash_movements: cash,
    }),
  );
  return db;
}

describe('a receipt elsewhere the closing tablet had not pulled (#1521)', () => {
  it('Caja and Mi turno ask for P2 only: the 120.00 takes off P1, not its overage', async () => {
    const closed = closedShift(700, ago(1), 15000);
    const db = await deviceWith([closed], [cross(800, closed)]);
    const desk = await readCashDesk(db, DEVICE);
    expect(desk?.leftHandIns.map((h) => [h.staffId, h.pending])).toEqual([[ANA.id, 5000]]);
    expect((await readMyShift(db, ANA.id)).toHandInClosed).toBe(5000);
  });

  it('a held receipt takes nothing off', async () => {
    const closed = closedShift(700, ago(1), 15000);
    const held: CashMovement = { ...cross(800, closed), flags: ['permission_missing'] };
    const db = await deviceWith([closed], [held]);
    expect((await readMyShift(db, ANA.id)).toHandInClosed).toBe(15000);
  });

  it('a manager lowering a receipt the close knew of puts the cash back', async () => {
    const closed = closedShift(700, ago(1), 5000);
    const got = cross(800, closed);
    const db = await deviceWith([closed], [got, fix(801, got, -5000)]);
    expect((await readMyShift(db, ANA.id)).toHandInClosed).toBe(8000);
    // one held as not a manager's lowers nothing
    const held = await deviceWith([closed], [got, fix(801, got, -5000, ['permission_missing'])]);
    expect((await readMyShift(held, ANA.id)).toHandInClosed).toBe(5000);
  });

  it('two receipts of P2 in two drawers are told apart, not P2 and the late one', async () => {
    const closed = closedShift(700, ago(1), 15000);
    const one = left(810, closed, 5000);
    const db = await deviceWith([closed], [cross(800, closed), one, left(811, closed, 5000)]);
    expect([...((await readCashDesk(db, DEVICE))?.receivedTwice ?? [])].sort()).toEqual(
      [one.id, id(811)].sort(),
    );
    const fine = await deviceWith([closed], [cross(800, closed), one]);
    expect((await readCashDesk(fine, DEVICE))?.receivedTwice.size).toBe(0);
  });
});

describe('an older closed shift goes once its cash is all received, as the corte reads it', () => {
  it('a late receipt and P2 received: it goes', async () => {
    const closed = closedShift(710, ago(30), 15000);
    const db = await deviceWith([closed], [cross(800, closed), left(810, closed, 5000)]);
    await applyPull(db, pullOf('11'));
    expect((await db.query(`SELECT id FROM pos_shift WHERE id = ?`, [closed.id])).length).toBe(0);
    // less than P2: it stays
    const owed = await deviceWith([closed], [cross(800, closed), left(810, closed, 4999)]);
    await applyPull(owed, pullOf('11'));
    expect((await owed.query(`SELECT id FROM pos_shift WHERE id = ?`, [closed.id])).length).toBe(1);
  });

  it('after a lowering correction it stays until that cash is received too', async () => {
    const closed = closedShift(710, ago(30), 5000);
    const got = cross(800, closed);
    const lowered = fix(801, got, -5000);
    const part = await deviceWith([closed], [got, lowered, left(810, closed, 5000)]);
    await applyPull(part, pullOf('11'));
    expect((await part.query(`SELECT id FROM pos_shift WHERE id = ?`, [closed.id])).length).toBe(1);
    const all = await deviceWith([closed], [got, lowered, left(810, closed, 8000)]);
    await applyPull(all, pullOf('11'));
    expect((await all.query(`SELECT id FROM pos_shift WHERE id = ?`, [closed.id])).length).toBe(0);
  });
});

describe('the listed figures never ask more than the close could say (security review)', () => {
  const kept = async (closed: Shift, cash: CashMovement[]) => {
    const db = await deviceWith([closed], cash);
    await applyPull(db, pullOf('11'));
    return (await db.query(`SELECT id FROM pos_shift WHERE id = ?`, [closed.id])).length === 1;
  };
  const docOf = (closed: Shift) => {
    const doc = closed.close?.hand_ins_left?.[0];
    if (doc == null) throw new Error('the close left nothing');
    return doc;
  };

  it('a close saying less than its payments asks for what it says, plus what was lowered', async () => {
    const closed = closedShift(710, ago(30), 100);
    const doc = docOf(closed);
    expect(leftPending(closed.id, doc, [])).toBe(100);
    expect(await kept(closed, [left(810, closed, 100)])).toBe(false);
    const got = cross(800, closed);
    const lowered = fix(801, got, -5000);
    expect(leftPending(closed.id, doc, [got, lowered])).toBe(5100);
    expect(await kept(closed, [got, lowered, left(810, closed, 5099)])).toBe(true);
    expect(await kept(closed, [got, lowered, left(810, closed, 5100)])).toBe(false);
  });

  it('a close saying more than its payments and short could make is read by its amount', async () => {
    const closed = closedShift(710, ago(30), 20000);
    const doc = docOf(closed);
    expect(leftPending(closed.id, doc, [cross(800, closed)])).toBe(20000);
    expect(await kept(closed, [cross(800, closed), left(810, closed, 19999)])).toBe(true);
  });

  it('a correction counts in its receipt’s shift only', async () => {
    const closed = closedShift(710, ago(30), 15000);
    const doc = docOf(closed);
    const got = cross(800, closed);
    const elsewhere = { ...fix(801, got, -5000), shift_id: OPEN.id };
    expect(leftPending(closed.id, doc, [got, elsewhere])).toBe(5000);
    expect(await kept(closed, [got, elsewhere, left(810, closed, 5000)])).toBe(false);
  });
});
