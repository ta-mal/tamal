import { readFileSync } from 'node:fs';
import type { CashMovement, Centavos, Order, Shift, ShiftReport } from '@tamal/api-client';
import { MoneyError } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { overDrawerCashOuts } from './overDrawer';
import { safeDropsOver } from './safeDrop';
import { localShiftReport } from './shiftReport';
import { expectedCashOf, shiftsById } from './shiftRules';

/**
 * The corte of the tablet against the server's, on the same documents: the cases are worked out
 * by `tamal_pos_core.shift_report` (Python) and kept in
 * `packages/api-contracts/vectors/shift_report.json`, which the Python tests prove is current.
 * Every field the tablet works out must be the same centavo, the long lists (strays, after the
 * close, paid into a closed shift, with their caps) included (#832); only `moved_sales` is the
 * server's alone (it needs receipts).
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
  /** #1632: the location's waiters collect at the table (left out: they do not). */
  waiters_collect?: boolean;
  /** #1930: the catalog's off-menu item ids (left out: none). */
  off_menu?: string[];
  expected: ShiftReport;
}

const { cases } = JSON.parse(readFileSync(FILE, 'utf8')) as { cases: Case[] };

const SERVER_ONLY = ['moved_sales', 'moved_sales_omitted'] as const;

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
      // #1632: tips owed to waiters only where they collect (the case says so)
      waitersCollect: each.waiters_collect ?? false,
      offMenu: new Set(each.off_menu ?? []),
    });
    const changedAfter = (each.expected.after_close ?? []).length > 0;
    if (shift.close == null || !changedAfter) {
      expect(withoutServerOnly(report)).toEqual(withoutServerOnly(each.expected));
      return;
    }
    // A closed shift keeps the cash it was counted against (a pull drops its orders); the
    // server sums again, so after a late payment or a refund the two differ by design. The
    // other numbers are the server's, and the sum by the server's rules is checked apart.
    const withoutSum = (r: ShiftReport) =>
      Object.fromEntries(
        Object.entries(withoutServerOnly(r)).filter(
          // #1656: how far drops left the drawer below zero is read from that sum too
          // TM-2278: so are the Salidas the corte marks
          ([key]) =>
            key !== 'expected_cash' &&
            key !== 'difference' &&
            key !== 'safe_drops_over' &&
            key !== 'over_drawer_cash_outs',
        ),
      );
    expect(withoutSum(report)).toEqual(withoutSum(each.expected));
    // the vector's close carries the sum its device made; the server's value after the change
    // differs, so the tablet's must equal the vector's close, not the function under test
    const closed =
      shift.recount?.close != null && !(shift.flags ?? []).includes('sync_conflict')
        ? shift.recount.close
        : shift.close;
    // a float a person cleared since moves it by the float that stands less the one the close
    // was summed from (a close with none keeps the rule of `countedAgainst`, proven apart)
    const standing = shift.resolution?.opening_float ?? shift.opening_float;
    const moved = closed.opening_float == null ? 0 : standing - closed.opening_float;
    expect(report.expected_cash).toBe(closed.expected_cash + moved);
    expect(report.difference).toBe(closed.counted_cash - (closed.expected_cash + moved));
    // #1656 review R1: the below-zero flag is read from the tablet's own sum, by the shared rule
    expect(report.safe_drops_over).toBe(
      safeDropsOver(report.safe_drops ?? (0 as Centavos), report.expected_cash),
    );
    expect(report.over_drawer_cash_outs).toEqual(
      overDrawerCashOuts(shift.id, each.cash_movements, report.expected_cash),
    );
  });

  it.each(cases)('$name: the rules sum the same expected cash', (each) => {
    const shift = each.shifts.find((s) => s.id === each.shift_id);
    if (shift === undefined) throw new Error(`${each.name}: shift_id is not in shifts`);
    const known = shiftsById(each.shifts);
    const ours = each.orders.filter((o) => o.location_id === shift.location_id);
    // #1489: every order of the location (a refund this drawer paid of another drawer's cash)
    const movements = each.cash_movements.filter((m) => m.shift_id === shift.id);
    const capped = Math.abs(each.expected.expected_cash) === Number.MAX_SAFE_INTEGER;
    expect(expectedCashOf(shift, ours, movements, known, each.closed_weekdays, true)).toBe(
      each.expected.expected_cash,
    );
    // #970: a close never saves a sum at the cap as a fact: it still refuses, only the corte shows it
    const closing = () => expectedCashOf(shift, ours, movements, known, each.closed_weekdays);
    if (capped) expect(closing).toThrow(MoneyError);
    else expect(closing()).toBe(each.expected.expected_cash);
  });
});
