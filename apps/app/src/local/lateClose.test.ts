import { type CashMovement, centavos, type Payment, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, shiftOf, T0 } from './fixtures.testing';
import { leftByClose, receivedElsewhereOf, tableCash } from './handIn';
import { leftHandIns, receivedTwice } from './leftHandIns';
import { closeShift } from './shiftDocs';

/**
 * #1521, #1522 (follow-ups of #1511, "cualquier-turno", proposed): a waiter's cash charged into a
 * shift and received in another open shift's drawer. The corte says how much other drawers
 * received (`received_elsewhere`); a close records what it knew of that, so what another drawer
 * received after a close made without it is not listed as left with her. The server's
 * `tamal_pos_core.table_cash` (`received_elsewhere_of`, `left_by_close`).
 */
const OLD = shiftOf(1);
const OTHER = id(2);
const NEXT = id(3);
const ANA = id(302);

function paid(n: number, amount: number): Payment {
  return {
    id: id(600 + n),
    check_id: id(500),
    shift_id: OLD.id,
    method: 'cash',
    amount: centavos(amount),
    tip: centavos(0),
    at_table: true,
    created_at: T0,
    created_by: ANA,
    device_id: id(901),
    reversal: null,
  };
}

/** Another open shift's drawer receives Ana's cash charged into `OLD`. */
function away(n: number, amount: number, covers: string[]): CashMovement {
  return {
    id: id(700 + n),
    shift_id: OTHER,
    kind: 'cash_in',
    amount: centavos(amount),
    reason_code: 'waiter_hand_in',
    from_staff_id: ANA,
    from_shift_id: OLD.id,
    covers_payment_ids: covers,
    created_at: T0,
    created_by: id(300),
    device_id: id(900),
  };
}

/** The next shift receives what `OLD`'s close left with Ana (a manager's PIN, #1487). */
function leftReceipt(n: number, amount: number): CashMovement {
  const { covers_payment_ids, ...rest } = away(n, amount, []);
  expect(covers_payment_ids).toEqual([]);
  return { ...rest, shift_id: NEXT };
}

function closed(left: number, known: number | null): Shift {
  return {
    ...shiftOf(1, { status: 'closed' }),
    close: {
      at: T0,
      by: id(300),
      counted: [],
      counted_cash: centavos(1000),
      expected_cash: centavos(1000),
      difference: centavos(0),
      hand_ins_left: [
        {
          staff_id: ANA,
          amount: centavos(left),
          ...(known === null ? {} : { received_elsewhere: centavos(known) }),
        },
      ],
    },
  };
}

describe('what other open shifts’ drawers received of her cash (#1522)', () => {
  it('the corte line says it, already out of what she owes', () => {
    const cash = tableCash(OLD, [paid(1, 13000)], [], [away(1, 13000, [id(601)])]);
    expect([cash.hands[0]?.elsewhere, cash.hands[0]?.pending]).toEqual([13000, 0]);
  });

  it('a receipt or a correction the server held received nothing elsewhere', () => {
    const held = { ...away(1, 13000, [id(601)]), flags: ['permission_missing' as const] };
    expect(receivedElsewhereOf(OLD.id, [held]).size).toBe(0);
    const cash = tableCash(OLD, [paid(1, 13000)], [], [held]);
    expect([cash.hands[0]?.elsewhere, cash.hands[0]?.pending]).toEqual([0, 13000]);
  });
});

describe('a close made before another drawer’s receipt arrived (#1521)', () => {
  const got = away(1, 13000, [id(601)]);

  it('what that drawer received is not listed as left with her', () => {
    expect(leftHandIns([closed(13000, 0)], [])).toHaveLength(1);
    expect(leftHandIns([closed(13000, 0)], [got])).toEqual([]);
    expect(leftByClose(closed(13000, 0).close, new Map([[ANA, 5000]]))).toEqual(
      new Map([[ANA, 8000]]),
    );
  });

  it('a close that knew of it, or one from before v0.99.0, leaves what it says', () => {
    expect(leftHandIns([closed(5000, 13000)], [got])[0]?.pending).toBe(5000);
    expect(leftHandIns([closed(13000, null)], [got])[0]?.pending).toBe(13000);
  });

  it('two receipts of the closed corte’s cash are marked against what is really left', () => {
    const twice = [leftReceipt(2, 4000), leftReceipt(3, 4000)];
    expect(receivedTwice([closed(13000, 0)], [got, ...twice]).size).toBe(2);
    expect(receivedTwice([closed(13000, null)], [got, ...twice]).size).toBe(0);
  });

  it('the close records what this tablet knew other drawers had received', () => {
    const shut = closeShift(
      shiftOf(1),
      {
        counted: [{ denomination: centavos(1000), count: 1 }],
        expected: 1000,
        note: null,
        handInsLeft: [
          { staff_id: ANA, amount: centavos(5000), received_elsewhere: centavos(13000) },
        ],
      },
      { by: id(300), deviceId: id(900), now: Date.parse(T0) },
    );
    expect(shut.close?.hand_ins_left).toEqual([
      { staff_id: ANA, amount: 5000, received_elsewhere: 13000 },
    ]);
  });
});
