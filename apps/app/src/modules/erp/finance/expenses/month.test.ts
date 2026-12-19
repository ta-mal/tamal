import { describe, expect, it } from 'vitest';
import type { LocationRef, PayrollEntry, RecurringExpense } from '@tamal/api-client';
import {
  fixedCostPrefill,
  missingFixedCosts,
  missingPayroll,
  monthEnd,
  monthLabel,
  monthStart,
  monthTotal,
  monthWeeks,
  shiftMonth,
} from './month';

const place = (id: string, name: string) => ({ id, name }) as LocationRef;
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

  it('marks Norte weeks 2 and 3 and nothing else', () => {
    const grid = missingPayroll([CENTRO, NORTE, PLAZA], weeks, entries);
    expect(
      grid.flatMap((r) =>
        r.cells.filter((c) => c.entry === null).map((c) => [r.place.name, c.week.start]),
      ),
    ).toEqual([
      ['Norte', '2026-12-07'],
      ['Norte', '2026-12-14'],
    ]);
  });

  it('a period of other dates that touches the week records it', () => {
    const fortnight = [pay('n', '2026-11-30', '2026-12-13')];
    const grid = missingPayroll([NORTE], weeks, fortnight);
    expect(grid[0]?.cells.map((c) => c.entry !== null)).toEqual([true, true, false]);
  });

  it('prefers the entry of exactly that week', () => {
    const both = [pay('n', '2026-11-30', '2026-12-13', 1), pay('n', '2026-12-07', '2026-12-13', 2)];
    const cell = missingPayroll([NORTE], weeks, both)[0]?.cells[1];
    expect(cell?.entry?.amount).toBe(2);
  });
});

describe('Falta in the fixed costs', () => {
  const costs = [
    cost('c', 'Renta', 3000000),
    cost('p', 'Renta', 2400000),
    cost('n', 'Gas', 150000),
    cost('c', 'Gas', 155000),
    cost('p', 'Gas', 150000),
  ];

  it('marks Renta Norte: every other branch has it and Norte has none', () => {
    const gaps = missingFixedCosts([CENTRO, NORTE, PLAZA], costs, '2026-12-01');
    expect(gaps).toEqual([
      { name: 'Renta', locationId: 'n', cents: 3000000, categoryId: 'cat-renta' },
    ]);
  });

  it('a cost that ended before the month is not there to be missing', () => {
    const old = [...costs, cost('n', 'Renta', 1, { ends_on: '2026-10-31' })];
    expect(missingFixedCosts([CENTRO, NORTE, PLAZA], old, '2026-12-01')).toHaveLength(1);
  });

  it('a cost that starts next month is not owed yet', () => {
    const later = [
      cost('c', 'Internet', 50000),
      cost('p', 'Internet', 50000, { starts_on: '2027-01-01' }),
    ];
    expect(missingFixedCosts([CENTRO, PLAZA], later, '2026-12-01')).toEqual([]);
  });

  it('one branch has nothing to compare with', () => {
    expect(missingFixedCosts([CENTRO], costs, '2026-12-01')).toEqual([]);
  });

  it('turns a gap into the add form of that cost', () => {
    const [gap] = missingFixedCosts([CENTRO, NORTE, PLAZA], costs, '2026-12-01');
    expect(gap && fixedCostPrefill(gap)).toEqual({
      name: 'Renta',
      cents: 3000000,
      categoryId: 'cat-renta',
      place: 'n',
    });
  });
});

describe('the month total', () => {
  it('adds what the statement says of expenses and payroll, in centavos', () => {
    expect(monthTotal({ expenses: 1234567, payroll: 2850000 })).toBe(4084567);
  });
});
