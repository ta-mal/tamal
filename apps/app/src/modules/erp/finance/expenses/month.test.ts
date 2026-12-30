import { describe, expect, it } from 'vitest';
import type { LocationRef, PayrollEntry, RecurringExpense } from '@tamal/api-client';
import {
  fixedOfMonth,
  missingPayroll,
  monthEnd,
  monthLabel,
  monthStart,
  payrollMonths,
  payrollOf,
  shiftMonth,
} from './month';

const place = (id: string, name: string): LocationRef => ({ id, name });
const CENTRO = place('c', 'Centro');
const NORTE = place('n', 'Norte');
const PLAZA = place('p', 'Plaza');

const pay = (loc: string, start: string, end: string, amount = 1000000) =>
  ({
    id: `${loc}${start}`,
    location_id: loc,
    period_start: start,
    period_end: end,
    amount,
    version: 1,
  }) as unknown as PayrollEntry;

const cost = (loc: string, name: string, amount: number, over: Partial<RecurringExpense> = {}) =>
  ({
    id: `${loc}${name}`,
    location_id: loc,
    category_id: 'cat-renta',
    name,
    amount,
    period: 'monthly',
    proration: 'open_days',
    starts_on: '2026-01-01',
    ends_on: null,
    version: 1,
    ...over,
  }) as unknown as RecurringExpense;

describe('the month', () => {
  it('starts, ends, shifts and is named', () => {
    expect(monthStart('2026-12-19')).toBe('2026-12-01');
    expect(monthEnd('2026-12-01')).toBe('2026-12-31');
    expect(monthEnd('2028-02-10')).toBe('2028-02-29');
    expect(shiftMonth('2026-12-01', -1)).toBe('2026-11-01');
    expect(shiftMonth('2026-01-01', -1)).toBe('2025-12-01');
    expect(monthLabel('2026-12-01')).toBe('Diciembre 2026');
  });
});

describe('payroll of a month', () => {
  it('a period counts only in the month it ends in, newest first', () => {
    const across = pay('c', '2026-11-30', '2026-12-06');
    const next = pay('c', '2026-12-07', '2026-12-13');
    expect(payrollOf([across, next], '2026-12-01')).toEqual([next, across]);
    expect(payrollOf([across, next], '2026-11-01')).toEqual([]);
  });

  it('offers every month from the oldest record to this one, or to a later record', () => {
    expect(payrollMonths([], '2026-12-19')).toEqual(['2026-12-01']);
    expect(payrollMonths([pay('c', '2026-10-05', '2026-10-11')], '2026-12-19')).toEqual([
      '2026-12-01',
      '2026-11-01',
      '2026-10-01',
    ]);
    expect(payrollMonths([pay('c', '2026-12-28', '2027-01-03')], '2026-12-30')).toEqual([
      '2027-01-01',
      '2026-12-01',
    ]);
  });
});

describe('weeks with no payroll', () => {
  const OPEN = new Map<string, readonly number[]>();
  const gaps = (
    places: LocationRef[],
    entries: PayrollEntry[],
    today: string,
    month = '2026-12-01',
    closed = OPEN,
  ) =>
    missingPayroll(places, entries, month, today, closed).map((g) => [
      g.place.name,
      g.start,
      g.end,
    ]);

  it('says each branch and week with nothing recorded, the latest first', () => {
    const entries = [
      pay('c', '2026-11-30', '2026-12-20'),
      pay('n', '2026-11-30', '2026-12-06'),
      pay('p', '2026-11-30', '2026-12-13'),
    ];
    expect(gaps([CENTRO, NORTE, PLAZA], entries, '2026-12-19')).toEqual([
      ['Norte', '2026-12-14', '2026-12-20'],
      ['Plaza', '2026-12-14', '2026-12-20'],
      ['Norte', '2026-12-07', '2026-12-13'],
    ]);
  });

  it('a week that has not started is not owed, and one that ends next month is of next month', () => {
    expect(gaps([NORTE], [], '2026-12-01')).toEqual([['Norte', '2026-11-30', '2026-12-06']]);
    expect(gaps([NORTE], [pay('n', '2026-11-30', '2026-12-27')], '2026-12-30')).toEqual([]);
    expect(gaps([NORTE], [], '2026-12-30', '2027-01-01')).toEqual([
      ['Norte', '2026-12-28', '2027-01-03'],
    ]);
  });

  it('asks only for the days no other period has, so the capture does not overlap', () => {
    expect(gaps([NORTE], [pay('n', '2026-11-30', '2026-12-15')], '2026-12-19')).toEqual([
      ['Norte', '2026-12-16', '2026-12-20'],
    ]);
    // the days recorded are today's and before: the rest of the week is not owed yet
    expect(gaps([NORTE], [pay('n', '2026-11-30', '2026-12-15')], '2026-12-15')).toEqual([]);
  });

  it('a day the branch does not open is not owed', () => {
    const tuesdayOn = [pay('n', '2026-12-01', '2026-12-06'), pay('n', '2026-12-08', '2026-12-13')];
    expect(gaps([NORTE], tuesdayOn, '2026-12-13', '2026-12-01', new Map([['n', [1]]]))).toEqual([]);
    expect(gaps([NORTE], tuesdayOn, '2026-12-13')).toHaveLength(2);
  });
});

describe('fixed costs of a month', () => {
  // 20 of 31 days of $30,000.00 at 96,774 centavos a day (99_recurring_expenses.test.sql)
  const range = { start: '2026-12-01', end: '2026-12-20' };
  const of = (
    costs: RecurringExpense[],
    said: { category_id: string; amount: number }[],
    expenses: { category_id: string; amount: number }[] = [],
    closed = new Map<string, readonly number[]>(),
  ) => fixedOfMonth({ said, expenses, costs, closed, range });

  it('is what the statement says of the category without its expenses', () => {
    expect(
      of(
        [cost('c', 'Renta', 3000000)],
        [
          { category_id: 'cat-renta', amount: 1935480 + 50000 },
          { category_id: 'cat-otra', amount: 700 },
        ],
        [{ category_id: 'cat-renta', amount: 50000 }],
      ),
    ).toEqual([
      { id: 'cat-renta', name: 'Renta', amount: 1935480, monthly: 3000000, days: [20, 31] },
    ]);
  });

  it('two costs of a category are one row: the server gives one figure for both', () => {
    const [row] = of(
      [cost('c', 'Luz', 100), cost('c', 'Internet', 200), cost('p', 'Luz', 300)],
      [{ category_id: 'cat-renta', amount: 400 }],
    );
    expect(row).toMatchObject({ name: 'Luz, Internet', amount: 400, monthly: 600, days: [20, 31] });
  });

  it('one that ended before is not there; one that ended inside counts its own days', () => {
    expect(of([cost('c', 'Renta', 1, { ends_on: '2026-11-30' })], [])).toEqual([]);
    expect(
      of(
        [cost('c', 'Renta', 3000000, { ends_on: '2026-12-10' })],
        [{ category_id: 'cat-renta', amount: 967742 }],
      ),
    ).toMatchObject([{ amount: 967742, monthly: 0, days: [10, 31] }]);
  });

  it('says nothing a month when one of the row has ended or is not monthly', () => {
    const said = [{ category_id: 'cat-renta', amount: 400 }];
    const now = cost('c', 'Local nuevo', 3000000);
    for (const other of [{ ends_on: '2026-12-10' }, { period: 'weekly' as const }])
      expect(of([now, cost('c', 'Otro', 500000, other)], said)[0]?.monthly).toBe(0);
  });

  it('says no days when the costs of the row count different ones', () => {
    const said = [{ category_id: 'cat-renta', amount: 400 }];
    const both = [cost('c', 'Renta', 100), cost('n', 'Renta', 200)];
    expect(of(both, said, [], new Map([['n', [1]]]))[0]?.days).toBeNull();
  });

  it('refuses figures of two different moments', () => {
    expect(() =>
      of(
        [cost('c', 'Renta', 1)],
        [{ category_id: 'cat-renta', amount: 10 }],
        [{ category_id: 'cat-renta', amount: 11 }],
      ),
    ).toThrow();
  });
});
