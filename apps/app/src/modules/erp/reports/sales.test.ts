import type { SalesReport } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { addDays, daysIn } from '../../../ui/dates';
import { chartUnit } from '../periods';
import {
  added,
  ASK_DAYS,
  averageMore,
  averageOf,
  comparedSlots,
  inBatches,
  rowsOf,
  SEEN_DAYS,
  slots,
} from './sales';

const day = (date: string) => ({ start: date, end: date });

describe('what is asked for', () => {
  it('goes day by day up to 14 days, and by the weeks of Monday beyond', () => {
    expect(slots({ start: '2026-12-28', end: '2026-12-30' })).toEqual([
      day('2026-12-28'),
      day('2026-12-29'),
      day('2026-12-30'),
    ]);
    expect(slots({ start: '2026-12-01', end: '2026-12-30' })).toEqual([
      { start: '2026-12-01', end: '2026-12-06' },
      { start: '2026-12-07', end: '2026-12-13' },
      { start: '2026-12-14', end: '2026-12-20' },
      { start: '2026-12-21', end: '2026-12-27' },
      { start: '2026-12-28', end: '2026-12-30' },
    ]);
  });

  it('never asks for more than the API takes, nor for a day twice, nor over 14 times', () => {
    for (let shift = 0; shift < 7; shift += 1)
      for (const length of [1, 7, 14, 15, 60, SEEN_DAYS]) {
        const start = addDays('2026-02-02', shift);
        const range = { start, end: addDays(start, length - 1) };
        expect(chartUnit(range)).not.toBe('month');
        const asked = slots(range);
        expect(asked.length).toBeLessThanOrEqual(14);
        for (const before of [1, 6, 30, SEEN_DAYS]) {
          const other = { start: '2025-03-05', end: addDays('2025-03-05', before - 1) };
          const { points, rest } = comparedSlots(asked, other);
          expect(points).toHaveLength(asked.length);
          const all = [...points.filter((p) => p !== null), ...rest];
          for (const each of [...asked, ...all]) {
            expect(daysIn(each)).toBeGreaterThan(0);
            expect(daysIn(each)).toBeLessThanOrEqual(ASK_DAYS);
          }
          // one after another, from its first day to its last
          expect(all[0]?.start).toBe(other.start);
          expect(all.at(-1)?.end).toBe(other.end);
          expect(all.reduce((sum, r) => sum + daysIn(r), 0)).toBe(before);
        }
      }
  });

  it('puts each compared day on the one in its place, and leaves the rest out of the line', () => {
    const now = slots({ start: '2026-12-28', end: '2026-12-29' });
    expect(comparedSlots(now, { start: '2026-12-01', end: '2026-12-04' })).toEqual({
      points: [day('2026-12-01'), day('2026-12-02')],
      rest: [{ start: '2026-12-03', end: '2026-12-04' }],
    });
    expect(comparedSlots(now, day('2026-12-01'))).toEqual({
      points: [day('2026-12-01'), null],
      rest: [],
    });
    // later than the period too
    expect(comparedSlots([day('2026-12-01')], day('2026-12-20')).points).toEqual([
      day('2026-12-20'),
    ]);
  });

  it('asks six at a time and keeps the order', async () => {
    let on = 0;
    let most = 0;
    const got = await inBatches([...Array(14).keys()], async (n) => {
      most = Math.max(most, (on += 1));
      await Promise.resolve();
      on -= 1;
      return n * 2;
    });
    expect(got).toEqual([...Array(14).keys()].map((n) => n * 2));
    expect(most).toBe(6);
  });
});

describe('the average ticket', () => {
  it('is the sales over the bills, rounded once, and nothing without bills', () => {
    // $1,000.00 in 7 bills is $142.857…
    expect(averageOf({ sales: 100_000, tickets: 7 })).toBe(14_300);
    // $140.495: rounded to the centavo first it would be $140.50, and then $141
    expect(averageOf({ sales: 28_099, tickets: 2 })).toBe(14_000);
    expect(averageOf({ sales: 0, tickets: 0 })).toBeNull();
    expect(averageOf(added([]))).toBeNull();
  });

  it('is of all the bills, never an average of averages', () => {
    const all = added([
      { sales: 10_000, tickets: 1 },
      { sales: 90_000, tickets: 9 },
      { sales: 0, tickets: 0 },
    ]);
    expect(averageOf(all)).toBe(10_000);
  });

  it('is compared without rounding each side first', () => {
    // 133.33… − 132.50 = 0.83…
    expect(averageMore({ sales: 40_000, tickets: 3 }, { sales: 26_500, tickets: 2 })).toBe(100);
    expect(averageMore({ sales: 0, tickets: 0 }, { sales: 26_500, tickets: 2 })).toBeNull();
  });
});

const answer = (
  group_by: SalesReport['group_by'],
  rows: Partial<SalesReport['rows'][number]>[],
): SalesReport => ({ group_by, rows }) as SalesReport;

describe('the rows', () => {
  it('one hour of several days is one row, with midnight at the end of the day', () => {
    const rows = rowsOf(
      answer('hour', [
        { key: '2026-12-28T13:00', tickets: 2, net_sales: 30_000, dish_refunds: 0 },
        { key: '2026-12-29T00:00', tickets: 1, net_sales: 5_000, dish_refunds: 0 },
        { key: '2026-12-29T13:00', tickets: 3, net_sales: 40_000, dish_refunds: 8_500 },
        { key: '2026-12-29T09:00', tickets: 1, net_sales: 7_000, dish_refunds: 0 },
      ] as never),
    );
    expect(rows.map((r) => [r.name, r.count, r.sales])).toEqual([
      ['9 a. m.', '1', 7_000],
      ['1 p. m.', '5', 61_500],
      ['12 a. m.', '1', 5_000],
    ]);
  });

  it('a waiter has the bills and what is left of the refunds; a dish its units', () => {
    expect(
      rowsOf(answer('staff', [{ key: 'a', label: 'Ana', tickets: 1200, net_sales: 900 }] as never)),
    ).toEqual([{ key: 'a', name: 'Ana', count: '1,200', sales: 900 }]);
    expect(
      rowsOf(
        answer('item', [
          { key: 'p', label: 'Gringa', units: '4.000000', net_sales: 34_000 },
          { key: 'q', label: 'Barbacoa', units: '0.750', net_sales: 24_000 },
        ] as never),
      ).map((r) => r.count),
    ).toEqual(['4', '0.75 kg']);
  });
});

describe('TM-2237 sales after dish refunds', () => {
  it('keeps the method’s tips separate and subtracts only its own refunds', () => {
    const rows = rowsOf(
      answer('payment_method', [
        {
          key: 'cash',
          label: 'Efectivo',
          tickets: 1,
          net_sales: 18000,
          tips: 2000,
          dish_refunds: 0,
        },
        { key: 'card', label: 'Tarjeta', tickets: 0, net_sales: 0, tips: 0, dish_refunds: 8500 },
      ] as never),
    );
    expect(rows).toEqual([
      { key: 'cash', name: 'Efectivo', count: '1', sales: 18000, tips: 2000 },
      { key: 'card', name: 'Tarjeta', count: '0', sales: -8500, tips: 0 },
    ]);
  });

  it('shows a refunded dish even with no units sold that day', () => {
    expect(
      rowsOf(
        answer('item', [
          { key: 'g', label: 'Gringa', units: '0', net_sales: 0, dish_refunds: 8500 },
        ] as never),
      ),
    ).toEqual([{ key: 'g', name: 'Gringa', count: '0', sales: -8500 }]);
  });
});
