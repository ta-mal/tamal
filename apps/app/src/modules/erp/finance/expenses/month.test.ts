import { describe, expect, it } from 'vitest';
import type { LocationRef, PayrollEntry, RecurringExpense } from '@tamal/api-client';
import {
  activeIn,
  missingPayroll,
  monthEnd,
  monthLabel,
  monthStart,
  monthTotal,
  monthWeeks,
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

  it('lists the Monday-to-Sunday weeks that touch the month and have started', () => {
    expect(monthWeeks('2026-12-01', '2026-12-19')).toEqual([
      { start: '2026-11-30', end: '2026-12-06' },
      { start: '2026-12-07', end: '2026-12-13' },
      { start: '2026-12-14', end: '2026-12-20' },
    ]);
    // a week that has not started yet is not owed
    expect(monthWeeks('2026-12-01', '2026-12-01')).toEqual([
      { start: '2026-11-30', end: '2026-12-06' },
    ]);
    // a finished month lists them all
    expect(monthWeeks('2026-11-01', '2026-12-19').map((w) => w.start)).toEqual([
      '2026-10-26',
      '2026-11-02',
      '2026-11-09',
      '2026-11-16',
      '2026-11-23',
      '2026-11-30',
    ]);
  });
});

describe('Falta in the payroll grid', () => {
  const weeks = monthWeeks('2026-12-01', '2026-12-19');
  const entries = [
    pay('c', '2026-11-30', '2026-12-06'),
    pay('c', '2026-12-07', '2026-12-13'),
    pay('c', '2026-12-14', '2026-12-20'),
    pay('n', '2026-11-30', '2026-12-06'),
    pay('p', '2026-11-30', '2026-12-06'),
    pay('p', '2026-12-07', '2026-12-13'),
    pay('p', '2026-12-14', '2026-12-20'),
  ];
  const gaps = (rows: ReturnType<typeof missingPayroll>) =>
    rows.flatMap((r) => r.cells.filter((c) => c.missing).map((c) => [r.place.name, c.week.start]));

  it('marks Norte weeks 2 and 3 and nothing else', () => {
    const grid = missingPayroll([CENTRO, NORTE, PLAZA], weeks, entries, '2026-12-01', '2026-12-19');
    expect(gaps(grid)).toEqual([
      ['Norte', '2026-12-07'],
      ['Norte', '2026-12-14'],
    ]);
  });

  it('a partial entry (1-3 dic) leaves the week missing', () => {
    const grid = missingPayroll(
      [NORTE],
      weeks,
      [pay('n', '2026-12-01', '2026-12-03')],
      '2026-12-01',
      '2026-12-19',
    );
    expect(grid[0]?.cells[0]?.missing).toBe(true);
  });

  it('days before the month or after today are not owed', () => {
    // week 30 nov-6 dic: only 1-6 dic count; a day of the next week not yet reached does not either
    const grid = missingPayroll(
      [NORTE],
      weeks,
      [pay('n', '2026-12-01', '2026-12-13')],
      '2026-12-01',
      '2026-12-10',
    );
    expect(grid[0]?.cells.map((c) => c.missing)).toEqual([false, false, false]);
  });

  it('a week that runs past the month end is owed only up to the month end', () => {
    const nov = monthWeeks('2026-11-01', '2026-12-20');
    const grid = missingPayroll(
      [NORTE],
      nov,
      [pay('n', '2026-11-23', '2026-11-30')],
      '2026-11-01',
      '2026-12-20',
    );
    expect(grid[0]?.cells.at(-1)?.week.start).toBe('2026-11-30');
    expect(grid[0]?.cells.at(-1)?.missing).toBe(false);
    expect(grid[0]?.cells.at(-2)?.missing).toBe(false);
  });

  it('a fortnight records both weeks and is said by its dates, not repeated as an amount', () => {
    const grid = missingPayroll(
      [NORTE],
      weeks,
      [pay('n', '2026-11-30', '2026-12-13')],
      '2026-12-01',
      '2026-12-13',
    );
    const [w1, w2] = grid[0]?.cells ?? [];
    expect([w1?.missing, w2?.missing]).toEqual([false, false]);
    expect([w1?.entry, w2?.entry]).toEqual([null, null]);
    expect(w1?.within?.period_end).toBe('2026-12-13');
  });

  it('shows the amount of the entry of exactly that week', () => {
    const grid = missingPayroll(
      [NORTE],
      weeks,
      [pay('n', '2026-11-30', '2026-12-06', 7)],
      '2026-12-01',
      '2026-12-06',
    );
    expect(grid[0]?.cells[0]?.entry?.amount).toBe(7);
  });
});

describe('fixed costs running in the month', () => {
  it('clips to the month', () => {
    expect(activeIn(cost('c', 'Renta', 1), '2026-12-01')).toBe(true);
    expect(activeIn(cost('c', 'Renta', 1, { ends_on: '2026-10-31' }), '2026-12-01')).toBe(false);
    expect(activeIn(cost('c', 'Renta', 1, { starts_on: '2027-01-01' }), '2026-12-01')).toBe(false);
    expect(activeIn(cost('c', 'Renta', 1, { ends_on: '2026-12-01' }), '2026-12-01')).toBe(true);
  });
});

describe('the month total', () => {
  it('adds what the statement says of expenses and payroll, in centavos', () => {
    expect(monthTotal({ expenses: 1234567, payroll: 2850000 })).toBe(4084567);
  });
});
