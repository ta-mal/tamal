import type { CashMovement, Payment, Shift } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, T0 } from './fixtures.testing';
import { PosError } from './orderDocs';
import {
  closeShift,
  correctMovement,
  expectedCash,
  openShift,
  recordMovement,
  signedEffect,
} from './shiftDocs';

const NOW = new Date(T0).toISOString();
const ACTOR = { by: id(300), deviceId: id(900), now: Date.parse(T0) };
const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};

function shift(more: Partial<Shift> = {}): Shift {
  return {
    id: id(700),
    location_id: LOCATION_ID,
    device_id: id(900),
    business_date: '2026-12-13',
    opened_at: T0,
    opened_by: id(300),
    opening_float: centavos(100000),
    status: 'open',
    close: null,
    updated_at: T0,
    flags: [],
    ...more,
  };
}

function movement(more: Partial<CashMovement> = {}): CashMovement {
  return {
    id: id(800),
    shift_id: id(700),
    kind: 'cash_out',
    amount: centavos(10000),
    reason_code: 'supplies',
    created_at: T0,
    created_by: id(300),
    device_id: id(900),
    ...more,
  };
}

function cashPayment(amount: number, tip = 0, more: Partial<Payment> = {}): Payment {
  return {
    id: id(1000 + amount),
    check_id: id(1),
    amount: centavos(amount),
    tip: centavos(tip),
    method: 'cash',
    shift_id: id(700),
    created_by: id(300),
    ...more,
  } as Payment;
}

describe('opening a shift', () => {
  it('writes an open shift of this device with the float and the business date', () => {
    const opened = openShift({ location: LOCATION, openingFloat: 150000 }, ACTOR);
    expect(opened).toMatchObject({
      location_id: LOCATION_ID,
      device_id: ACTOR.deviceId,
      opened_by: ACTOR.by,
      opening_float: 150000,
      status: 'open',
      close: null,
      business_date: '2026-12-13',
      opened_at: NOW,
    });
  });

  it.each([-1, 1.5, Number.NaN, 2 ** 53])('refuses a float of %s', (bad) => {
    expect(() => openShift({ location: LOCATION, openingFloat: bad }, ACTOR)).toThrow(PosError);
  });

  it('accepts a float of zero', () => {
    expect(openShift({ location: LOCATION, openingFloat: 0 }, ACTOR).opening_float).toBe(0);
  });
});

describe('cash in and out', () => {
  it('records an amount above zero with its reason, on this shift', () => {
    const made = recordMovement(
      {
        shiftId: id(700),
        kind: 'cash_out',
        amount: 25050,
        reasonCode: 'supplies',
        note: ' hielo ',
      },
      ACTOR,
    );
    expect(made).toMatchObject({
      shift_id: id(700),
      kind: 'cash_out',
      amount: 25050,
      reason_code: 'supplies',
      note: 'hielo',
      created_by: ACTOR.by,
      device_id: ACTOR.deviceId,
    });
  });

  it('cuts a long note at 500 characters (not 500 code units), never in the middle of an emoji', () => {
    const note = `${'a'.repeat(499)}\u{1F600}\u{1F600}`;
    const made = recordMovement(
      { shiftId: id(700), kind: 'cash_out', amount: 100, reasonCode: 'supplies', note },
      ACTOR,
    );
    expect(made.note).toBe(`${'a'.repeat(499)}\u{1F600}`);
  });

  it('refuses zero, a negative, a fraction and a correction made by hand', () => {
    for (const amount of [0, -5, 10.5]) {
      expect(() =>
        recordMovement({ shiftId: id(700), kind: 'cash_in', amount, reasonCode: 'x' }, ACTOR),
      ).toThrow(PosError);
    }
    expect(() =>
      recordMovement(
        { shiftId: id(700), kind: 'correction' as never, amount: 5, reasonCode: 'x' },
        ACTOR,
      ),
    ).toThrow(PosError);
  });

  it('refuses a movement with no reason', () => {
    expect(() =>
      recordMovement({ shiftId: id(700), kind: 'cash_in', amount: 100, reasonCode: '' }, ACTOR),
    ).toThrow(/reason/);
  });
});

describe('a correction', () => {
  it('fixes a withdrawal typed with an extra zero by a new entry that points at it', () => {
    const wrong = movement({ kind: 'withdrawal', amount: centavos(100000) });
    const fix = correctMovement(wrong, [], { rightAmount: 10000, reasonCode: 'typo' }, ACTOR);
    expect(fix).toMatchObject({
      kind: 'correction',
      corrects_id: wrong.id,
      amount: 90000, // $900.00 goes back into the drawer
      reason_code: 'typo',
    });
    expect(signedEffect(wrong) + signedEffect(fix)).toBe(-10000);
  });

  it('counts the corrections already made, so a second fix is relative to what stands', () => {
    const wrong = movement({ kind: 'cash_out', amount: centavos(100000) });
    const first = movement({
      id: id(801),
      kind: 'correction',
      corrects_id: wrong.id,
      amount: centavos(90000),
    });
    const second = correctMovement(
      wrong,
      [first],
      { rightAmount: 5000, reasonCode: 'typo' },
      ACTOR,
    );
    expect(second.amount).toBe(5000); // from $100.00 out to $50.00 out
  });

  it('refuses a correction that changes nothing', () => {
    const wrong = movement({ amount: centavos(10000) });
    expect(() =>
      correctMovement(wrong, [], { rightAmount: 10000, reasonCode: 'typo' }, ACTOR),
    ).toThrow(/nothing/);
  });

  it('refuses to correct a correction', () => {
    const fix = movement({ kind: 'correction', corrects_id: id(1), amount: centavos(5) });
    expect(() => correctMovement(fix, [], { rightAmount: 1, reasonCode: 'typo' }, ACTOR)).toThrow(
      PosError,
    );
  });
});

describe('expected cash (money rule 14)', () => {
  it('is the float, plus cash taken with tips, plus cash in, minus cash out and withdrawals', () => {
    const expected = expectedCash(
      shift({ opening_float: centavos(100000) }),
      [cashPayment(43000, 5000), cashPayment(15000)],
      [
        movement({ id: id(801), kind: 'cash_in', amount: centavos(20000) }),
        movement({ id: id(802), kind: 'cash_out', amount: centavos(7550) }),
        movement({ id: id(803), kind: 'withdrawal', amount: centavos(50000) }),
      ],
    );
    expect(expected).toBe(100000 + 43000 + 5000 + 15000 + 20000 - 7550 - 50000);
  });

  it('leaves out card payments, reversed payments and other shifts', () => {
    const expected = expectedCash(
      shift({ opening_float: centavos(1000) }),
      [
        cashPayment(5000, 0, { method: 'card' }),
        cashPayment(6000, 0, { reversal: { at: T0, by: id(300), reason_code: 'x' } }),
        cashPayment(7000, 0, { shift_id: id(701) }),
        cashPayment(300),
      ],
      [],
    );
    expect(expected).toBe(1300);
  });

  it('applies a correction by its signed amount', () => {
    const wrong = movement({ kind: 'cash_out', amount: centavos(100000) });
    const fix = movement({
      id: id(801),
      kind: 'correction',
      corrects_id: wrong.id,
      amount: centavos(90000),
    });
    expect(expectedCash(shift({ opening_float: centavos(200000) }), [], [wrong, fix])).toBe(
      200000 - 10000,
    );
  });
});

describe('closing', () => {
  it('counts by denomination and keeps expected, counted and difference', () => {
    const closed = closeShift(
      shift(),
      {
        counted: [
          { denomination: centavos(50000), count: 2 },
          { denomination: centavos(20000), count: 1 },
          { denomination: centavos(100), count: 5 },
        ],
        expected: 120000,
        note: null,
      },
      ACTOR,
    );
    expect(closed.status).toBe('closed');
    expect(closed.close).toMatchObject({
      by: ACTOR.by,
      at: NOW,
      counted_cash: 120500,
      expected_cash: 120000,
      difference: 500,
    });
    expect(closed.updated_at).toBe(NOW);
  });

  it('records the float its expected cash was summed from: a clearance it pulled, else the shift’s', () => {
    const counted = [{ denomination: centavos(50000), count: 2 }];
    const plain = closeShift(shift(), { counted, expected: 100000, note: null }, ACTOR);
    expect(plain.close?.opening_float).toBe(100000);
    const cleared = shift({
      resolution: {
        at: T0,
        by: id(301),
        opening_float: centavos(90000),
        counted_cash: null,
      },
    });
    const closed = closeShift(cleared, { counted, expected: 90000, note: null }, ACTOR);
    expect(closed.close?.opening_float).toBe(90000);
  });

  it('a short drawer has a negative difference', () => {
    const closed = closeShift(
      shift(),
      { counted: [{ denomination: centavos(50000), count: 1 }], expected: 60000, note: 'faltó' },
      ACTOR,
    );
    expect(closed.close?.difference).toBe(-10000);
    expect(closed.close?.note).toBe('faltó');
  });

  it('refuses a close with nothing counted, whatever the screen allowed', () => {
    expect(() => closeShift(shift(), { counted: [], expected: 60000, note: null }, ACTOR)).toThrow(
      /nothing counted/,
    );
    // A drawer counted as zero is a count: "0" typed on a denomination still closes.
    const empty = closeShift(
      shift(),
      { counted: [{ denomination: centavos(100), count: 0 }], expected: 0, note: null },
      ACTOR,
    );
    expect(empty.close?.counted_cash).toBe(0);
  });

  it('refuses a shift already closed and a count out of range', () => {
    const closed = closeShift(
      shift(),
      { counted: [{ denomination: centavos(100), count: 1 }], expected: 100, note: null },
      ACTOR,
    );
    expect(() => closeShift(closed, { counted: [], expected: 0, note: null }, ACTOR)).toThrow(
      /closed/,
    );
    expect(() =>
      closeShift(
        shift(),
        { counted: [{ denomination: centavos(100), count: 10000 }], expected: 0, note: null },
        ACTOR,
      ),
    ).toThrow();
  });
});
