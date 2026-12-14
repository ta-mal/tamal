import { readFileSync } from 'node:fs';
import type { CashMovement, Order, Shift, ShiftReport } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { localShiftReport } from './shiftReport';

/**
 * The corte of the tablet against the server's, on the same documents: the cases are worked out
 * by `tamal_pos_core.shift_report` (Python) and kept in
 * `packages/api-contracts/vectors/shift_report.json`, which the Python tests prove is current.
 * Every field the tablet works out must be the same centavo; the four long lists (strays, after
 * the close, paid into a closed shift, moved sales) are the server's alone for now.
 */
const FILE = new URL(
  '../../../../packages/api-contracts/vectors/shift_report.json',
  import.meta.url,
);

interface Case {
  name: string;
  why: string;
  shift_id: string;
  shifts: Shift[];
  orders: Order[];
  cash_movements: CashMovement[];
  names: Record<string, string>;
  location_name: string;
  closed_weekdays: number[];
  expected: ShiftReport;
}

const { cases } = JSON.parse(readFileSync(FILE, 'utf8')) as { cases: Case[] };

const SERVER_ONLY = [
  'stray_payments',
  'stray_payments_omitted',
  'after_close',
  'after_close_omitted',
  'paid_into_closed',
  'paid_into_closed_omitted',
  'moved_sales',
  'moved_sales_omitted',
] as const;

function withoutServerOnly(report: ShiftReport): Record<string, unknown> {
  const left = (key: string) => !(SERVER_ONLY as readonly string[]).includes(key);
  return Object.fromEntries(Object.entries(report).filter(([key]) => left(key)));
}

describe('the corte on the tablet equals the server report (vectors/shift_report.json)', () => {
  it('has the cases the contract names', () => {
    expect(cases.length).toBeGreaterThanOrEqual(10);
    expect(cases.map((each) => each.name)).toContain('payment_reversed_after_close');
  });

  it.each(cases)('$name', (each) => {
    const shift = each.shifts.find((s) => s.id === each.shift_id);
    if (shift === undefined) throw new Error(`${each.name}: shift_id is not in shifts`);
    const report = localShiftReport({
      shift,
      shifts: each.shifts,
      orders: each.orders,
      movements: each.cash_movements,
      names: each.names,
      locationName: each.location_name,
      closedWeekdays: each.closed_weekdays,
    });
    expect(withoutServerOnly(report)).toEqual(withoutServerOnly(each.expected));
  });
});
