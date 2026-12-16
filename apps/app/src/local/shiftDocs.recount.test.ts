import { readFileSync } from 'node:fs';
import { centavos, type Order, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { recountShift } from './shiftDocs';
import { cashAfterClose, ordersTaken, shiftsById } from './shiftRules';

/**
 * A closed shift counted again is counted against the cash of its close plus the cash taken
 * into its drawer after it (contract 03 section 5.1 rule 6, #1028). The cases are worked out by
 * the server's `expected_cash_of` and kept in `packages/api-contracts/vectors/shift_recount.json`
 * (the Python tests prove the file is current): the tablet must write the same centavo.
 */
const FILE = new URL(
  '../../../../packages/api-contracts/vectors/shift_recount.json',
  import.meta.url,
);

interface Case {
  name: string;
  shift_id: string;
  shifts: Shift[];
  orders: Order[];
  closed_weekdays: number[];
  expected_cash: number;
}

const { cases } = JSON.parse(readFileSync(FILE, 'utf8')) as { cases: Case[] };

describe('a recount is counted against the server sum (vectors/shift_recount.json)', () => {
  it('has the cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(5);
  });

  it.each(cases)('$name', (each) => {
    const shift = each.shifts.find((s) => s.id === each.shift_id);
    if (shift?.close == null) throw new Error(`${each.name}: the shift is not closed`);
    const known = shiftsById(each.shifts);
    const taken = ordersTaken(shift, each.orders, known, each.closed_weekdays);
    const late = cashAfterClose(shift, taken, known, each.closed_weekdays);
    const counted = [{ denomination: centavos(100), count: 1 }];
    // the tablet's clock is behind the late payments it counts: the recount is stamped no
    // earlier than they are, so a second recount does not add them again
    const now = Date.parse(shift.close.at) + 1;
    const next = recountShift(
      shift,
      { counted, reason: 'Conté mal', lateCash: late.cash, lateUntil: late.until },
      { by: shift.close.by, deviceId: shift.device_id, now },
    );
    expect(next.close?.expected_cash).toBe(each.expected_cash);
    expect(next.close?.difference).toBe(100 - each.expected_cash);
    expect(Date.parse(next.close?.at ?? '')).toBeGreaterThanOrEqual(late.until);
    expect(cashAfterClose(next, taken, known, each.closed_weekdays).cash).toBe(0);
  });
});
