import { describe, expect, it } from 'vitest';
import type { PayrollEntry, RecurringExpense } from '@tamal/api-client';
import { fixedCostCreateBody, fixedCostUpdateBody, perDay, storedFixedCost } from './fixedCosts';
import { chargedDays } from './month';
import {
  deleteQuestion,
  lastWeek,
  payrollCreateBody,
  payrollUpdateBody,
  periodLabel,
  periodOk,
} from './payroll';

const RENT = {
  id: 'r1',
  location_id: 'loc',
  category_id: 'cat',
  name: 'Renta',
  amount: 3000000,
  period: 'monthly',
  proration: 'open_days',
  starts_on: '2026-01-01',
  ends_on: null,
  version: 4,
} as unknown as RecurringExpense;

const WEEK = {
  id: 'p1',
  location_id: 'loc',
  period_start: '2026-11-23',
  period_end: '2026-11-29',
  amount: 2850000,
  version: 2,
} as unknown as PayrollEntry;

describe('fixed cost payloads', () => {
  it('create sends the keypad amount as integer centavos, trimmed name, and the from date', () => {
    const body = fixedCostCreateBody({
      name: '  Luz ',
      cents: 125050,
      categoryId: 'cat',
      place: 'loc',
      from: '2026-12-01',
    });
    expect(body).toEqual({
      name: 'Luz',
      amount: 125050,
      category_id: 'cat',
      location_id: 'loc',
      starts_on: '2026-12-01',
    });
    expect(Number.isInteger(body.amount)).toBe(true);
  });
  it('update sends the version and only what changed', () => {
    expect(
      fixedCostUpdateBody(RENT, { name: 'Renta', cents: 3000000, categoryId: 'cat', endsOn: '' }),
    ).toEqual({ version: 4 });
    expect(
      fixedCostUpdateBody(RENT, {
        name: 'Renta local',
        cents: 3100050,
        categoryId: 'cat',
        endsOn: '',
      }),
    ).toEqual({ version: 4, name: 'Renta local', amount: 3100050 });
  });
  it('update ends the cost on a date when one is set', () => {
    expect(
      fixedCostUpdateBody(RENT, {
        name: 'Renta',
        cents: 3000000,
        categoryId: 'cat',
        endsOn: '2026-12-31',
      }),
    ).toEqual({ version: 4, ends_on: '2026-12-31' });
  });
});

describe('fixed cost end date', () => {
  it('clearing "Termina el" sends ends_on null', () => {
    const ended = { ...RENT, ends_on: '2026-12-31' } as RecurringExpense;
    expect(
      fixedCostUpdateBody(ended, { name: 'Renta', cents: 3000000, categoryId: 'cat', endsOn: '' }),
    ).toEqual({ version: 4, ends_on: null });
  });
});

describe('payroll payloads', () => {
  it('create sends integer centavos for the period and branch', () => {
    expect(
      payrollCreateBody({ cents: 2850050, place: 'loc', start: '2026-11-23', end: '2026-11-29' }),
    ).toEqual({
      amount: 2850050,
      location_id: 'loc',
      period_start: '2026-11-23',
      period_end: '2026-11-29',
    });
  });
  it('update sends the version and only what changed', () => {
    expect(
      payrollUpdateBody(WEEK, { cents: 2900000, start: '2026-11-23', end: '2026-11-29' }),
    ).toEqual({ version: 2, amount: 2900000 });
  });
});

describe('payroll periods', () => {
  it('last week is the Monday to Sunday before the current week', () => {
    expect(lastWeek('2026-12-01')).toEqual({ start: '2026-11-23', end: '2026-11-29' });
    expect(lastWeek('2026-12-06')).toEqual({ start: '2026-11-23', end: '2026-11-29' }); // Sunday
    expect(lastWeek('2026-12-07')).toEqual({ start: '2026-11-30', end: '2026-12-06' }); // Monday
  });
  it('needs an end that is not before the start', () => {
    expect(periodOk('2026-11-23', '2026-11-29')).toBe(true);
    expect(periodOk('2026-11-23', '2026-11-23')).toBe(true);
    expect(periodOk('2026-11-24', '2026-11-23')).toBe(false);
    expect(periodOk('', '2026-11-23')).toBe(false);
  });
  it('says a period in Spanish', () => {
    expect(periodLabel('2026-11-23', '2026-11-29')).toBe('23 nov – 29 nov 2026');
  });
});

describe('payroll delete question', () => {
  it('names the branch and the dates', () => {
    expect(deleteQuestion('Centro', '2026-11-23', '2026-11-29')).toBe(
      '¿Eliminar la nómina de Centro del 23 nov – 29 nov 2026?',
    );
  });
});

// The figures of supabase/tests/99_recurring_expenses.test.sql: $30,000.00 a month.
describe('what a fixed cost charges a day', () => {
  const calendar = { ...RENT, proration: 'calendar_days' } as RecurringExpense;
  it('is the month over its open days, in whole centavos', () => {
    expect(perDay(RENT, [], '2026-11-15')).toBe(100000);
    expect(perDay(RENT, [], '2026-12-01')).toBe(96774);
    expect(perDay(RENT, [1], '2026-12-01')).toBe(111111); // closed on Mondays: 27 days
    expect(perDay(calendar, [1], '2026-12-01')).toBe(96774);
  });
  it('counts the days it runs inside some dates', () => {
    const december = { start: '2026-12-01', end: '2026-12-31' };
    expect(chargedDays(RENT, [1], december)).toBe(27);
    expect(chargedDays({ ...RENT, ends_on: '2026-12-10' }, [], december)).toBe(10);
    expect(chargedDays({ ...RENT, starts_on: '2026-12-22' }, [], december)).toBe(10);
    expect(chargedDays({ ...RENT, ends_on: '2026-11-30' }, [], december)).toBe(0);
  });
});

describe('finding a fixed cost whose answer was lost', () => {
  const same = { name: 'Renta', cents: 3000000, categoryId: 'cat', endsOn: '' };
  const raised = { ...same, cents: 3100000 };
  const ended = { ...RENT, ends_on: '2026-12-14', version: 5 } as RecurringExpense;
  const next = {
    ...RENT,
    id: 'r2',
    amount: 3100000,
    starts_on: '2026-12-15',
    version: 1,
  } as RecurringExpense;

  it('is the row itself when it holds the form', () => {
    const renamed = { ...RENT, name: 'Renta local', version: 5 };
    expect(storedFixedCost([renamed], RENT, { ...same, name: ' Renta local ' })).toBe(renamed);
    expect(storedFixedCost([renamed], RENT, same)).toBeUndefined();
  });
  it('is the new row the day after the old one ends, for a new amount', () => {
    expect(storedFixedCost([ended, next], RENT, raised)).toBe(next);
  });
  it('is not a row of somebody else', () => {
    const other = { ...next, starts_on: '2026-12-20' };
    expect(storedFixedCost([ended, other], RENT, raised)).toBeUndefined();
    const elsewhere = { ...next, location_id: 'x' };
    expect(storedFixedCost([ended, elsewhere], RENT, raised)).toBeUndefined();
    expect(storedFixedCost([], RENT, raised)).toBeUndefined();
  });
});
