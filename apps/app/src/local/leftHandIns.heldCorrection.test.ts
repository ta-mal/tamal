import { type CashMovement, centavos, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot } from './apply';
import { ANA, id, pullOf, shiftOf, snapshotOf, T0 } from './fixtures.testing';
import { receivedAfterClose } from './handIn';
import { readMyShift } from './myShift';
import { readCashDesk } from './shiftStore';

/**
 * #1527: a correction of a receipt of a closed corte's left cash (`from_shift_id`, no
 * `covers_payment_ids`) is a manager's, as the receipt is. One the server held as not a manager's
 * (`permission_missing`, `unknown_staff`, `identity_unverified`) changes nothing in what the
 * closed corte received after the close: Caja's "De un corte cerrado", her Mi turno and the prune
 * of the closed shift read the receipt as it was. It stays in its own drawer's count.
 */
const DEVICE = id(900);
const DAY = 24 * 3600 * 1000;
const ago = (days: number) => new Date(Date.parse(T0) - days * DAY).toISOString();

const closedShift = (n: number, at: string): Shift =>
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
      hand_ins_left: [{ staff_id: ANA.id, amount: centavos(3500) }],
    },
  });

const LEFT = closedShift(700, ago(1));
const OLD = closedShift(710, ago(30)); // older than the device keeps a closed shift
const OPEN = shiftOf(701); // this tablet's open shift

type Flags = NonNullable<CashMovement['flags']>;

function receipt(n: number, from: Shift, flags: Flags = []): CashMovement {
  return {
    id: id(n),
    shift_id: OPEN.id,
    kind: 'cash_in',
    amount: centavos(3500),
    reason_code: 'waiter_hand_in',
    from_staff_id: ANA.id,
    from_shift_id: from.id,
    created_at: T0,
    created_by: id(302),
    device_id: OPEN.device_id,
    flags,
  };
}

function fix(n: number, of: CashMovement, amount: number, flags: Flags): CashMovement {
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
    flags,
  };
}

async function deviceWith(left: Shift[], cash: CashMovement[]) {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      staff: [ANA],
      open_orders: [],
      open_shifts: [OPEN],
      left_shifts: left,
      cash_movements: cash,
    }),
  );
  return db;
}

describe('a held correction of a closed corte’s left-cash receipt (#1527)', () => {
  const held: Flags = ['permission_missing', 'unknown_staff', 'identity_unverified'];
  for (const flag of held) {
    it(`held ${flag}: the cash stays received in the closed corte, counted in its own drawer`, async () => {
      const got = receipt(800, LEFT);
      const lowered = fix(801, got, -3500, [flag]);
      expect(receivedAfterClose(LEFT.id, [got, lowered]).get(ANA.id)).toBe(3500);
      const db = await deviceWith([LEFT], [got, lowered]);
      const desk = await readCashDesk(db, DEVICE);
      expect(desk?.leftHandIns).toEqual([]);
      expect(desk?.expected).toBe(1000 + 3500 - 3500);
      expect((await readMyShift(db, ANA.id)).toHandInClosed).toBe(0);
    });
  }

  it('a standing correction still lowers what was received', async () => {
    const got = receipt(800, LEFT);
    const db = await deviceWith([LEFT], [got, fix(801, got, -1500, [])]);
    expect((await readCashDesk(db, DEVICE))?.leftHandIns).toMatchObject([
      { staffId: ANA.id, pending: 1500 },
    ]);
    expect((await readMyShift(db, ANA.id)).toHandInClosed).toBe(1500);
  });

  it('review round 1: a held receipt receives nothing in the closed corte', async () => {
    const got = receipt(800, LEFT, ['permission_missing']);
    expect(receivedAfterClose(LEFT.id, [got]).size).toBe(0);
    const db = await deviceWith([LEFT], [got]);
    const desk = await readCashDesk(db, DEVICE);
    // still owed in Caja and in Mi turno; its own drawer counts it, for a manager to look at
    expect(desk?.leftHandIns).toMatchObject([{ staffId: ANA.id, pending: 3500 }]);
    expect(desk?.expected).toBe(1000 + 3500);
    expect((await readMyShift(db, ANA.id)).toHandInClosed).toBe(3500);
  });

  it('a manager’s redo of a held receipt is no second receipt', async () => {
    const db = await deviceWith(
      [LEFT],
      [receipt(800, LEFT, ['identity_unverified']), receipt(801, LEFT)],
    );
    const desk = await readCashDesk(db, DEVICE);
    expect(desk?.receivedTwice.size).toBe(0);
    expect(desk?.leftHandIns).toEqual([]);
  });

  it('a held lowering correction does not keep an old closed shift on the device', async () => {
    const got = receipt(810, OLD);
    const held = await deviceWith([OLD], [got, fix(811, got, -100, ['permission_missing'])]);
    await applyPull(held, pullOf('11'));
    expect((await held.query(`SELECT id FROM pos_shift WHERE id = ?`, [OLD.id])).length).toBe(0);
    // the same correction standing: 34.00 of 35.00 received, still owed, it stays
    const standing = await deviceWith([OLD], [got, fix(811, got, -100, [])]);
    await applyPull(standing, pullOf('11'));
    expect((await standing.query(`SELECT id FROM pos_shift WHERE id = ?`, [OLD.id])).length).toBe(
      1,
    );
  });
});
