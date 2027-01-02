import { readFileSync } from 'node:fs';
import type { CashMovement, Order, Shift, ShiftReport } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { changedPayments } from './changeMethod';
import { localShiftReport } from './shiftReport';

/**
 * #1829 (proposed, "cambiar-forma-de-pago"): the tablet reads a change of method on a closed
 * bill as the server does, on the same documents. The cases are worked out by
 * `tamal_pos_core.change_method` and `shift_report` (Python) and kept in
 * `packages/api-contracts/vectors/change_method.json`, which the Python tests prove is current.
 */
const FILE = new URL(
  '../../../../packages/api-contracts/vectors/change_method.json',
  import.meta.url,
);

interface RuleCase {
  name: string;
  order: Order;
  expected: { changed: string[]; flags: string[] };
}

interface CorteCase {
  name: string;
  shift_id: string;
  shifts: Shift[];
  orders: Order[];
  cash_movements: CashMovement[];
  names: Record<string, string>;
  location_name: string;
  closed_weekdays: number[];
  waiters_collect: boolean;
  expected: ShiftReport;
}

const { rules, corte } = JSON.parse(readFileSync(FILE, 'utf8')) as {
  rules: RuleCase[];
  corte: CorteCase[];
};

const SERVER_ONLY = ['moved_sales', 'moved_sales_omitted'];
const withoutServerOnly = (report: ShiftReport) =>
  Object.fromEntries(Object.entries(report).filter(([key]) => !SERVER_ONLY.includes(key)));

describe('a change of method reads the same on the tablet (vectors/change_method.json)', () => {
  it('has the cases the ticket names', () => {
    expect(rules.map((c) => c.name)).toEqual(
      expect.arrayContaining(['cash_to_card', 'card_to_cash', 'two_devices']),
    );
    expect(corte.map((c) => c.name)).toEqual(
      expect.arrayContaining(['cash_to_card', 'card_to_cash', 'tip_carried', 'two_devices']),
    );
  });

  it.each(rules)('$name: the payments a whole change replaced', (each) => {
    expect([...changedPayments(each.order).keys()].sort()).toEqual(each.expected.changed);
  });

  it.each(corte)('$name: the corte equals the server report', (each) => {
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
      waitersCollect: each.waiters_collect,
    });
    expect(withoutServerOnly(report)).toEqual(withoutServerOnly(each.expected));
  });
});
