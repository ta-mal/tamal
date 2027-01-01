import type { SalesReport } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import {
  added,
  averageMore,
  averageOf,
  comparedSlots,
  inBatches,
  partsOf,
  rowsOf,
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

  it('goes by calendar month past 14 weeks, a year in 12 points', () => {
    const year = slots({ start: '2026-01-01', end: '2026-12-30' });
    expect(year).toHaveLength(12);
    expect(year[0]).toEqual({ start: '2026-01-01', end: '2026-01-31' });
    expect(year[1]).toEqual({ start: '2026-02-01', end: '2026-02-28' });
    expect(year[11]).toEqual({ start: '2026-12-01', end: '2026-12-30' });
    // 366 days that start mid month touch 13 months, under the 14 points of the chart
    expect(slots({ start: '2025-12-30', end: '2026-12-30' })).toHaveLength(13);
    expect(slots({ start: '2026-01-01', end: '2026-04-09' })).toHaveLength(4);
  });

  it('puts every day in one slot, days with nothing too, and adds its bills', () => {
    const rows = [
      { key: '2026-01-31', tickets: 2, net_sales: 30_000, dish_refunds: 0 },
      { key: '2026-02-01', tickets: 1, net_sales: 5_000, dish_refunds: 8_500 },
    ] as never;
    expect(partsOf({ rows }, slots({ start: '2026-01-01', end: '2026-04-30' }))).toEqual([
      { sales: 30_000, tickets: 2 },
      { sales: -3_500, tickets: 1 },
      { sales: 0, tickets: 0 },
      { sales: 0, tickets: 0 },
    ]);
  });

  it('puts each compared day on the one in its place; past its end there is none', () => {
    const now = slots({ start: '2026-12-28', end: '2026-12-29' });
    expect(comparedSlots(now, { start: '2026-12-01', end: '2026-12-04' })).toEqual([
      day('2026-12-01'),
      day('2026-12-02'),
    ]);
    expect(comparedSlots(now, day('2026-12-01'))).toEqual([day('2026-12-01'), null]);
    // later than the period too
    expect(comparedSlots([day('2026-12-01')], day('2026-12-20'))).toEqual([day('2026-12-20')]);
  });

  it('compares months with months, over a 29 February too', () => {
    const now = slots({ start: '2029-01-01', end: '2029-12-30' });
    const before = comparedSlots(now, { start: '2028-01-01', end: '2028-12-30' });
    expect(before[1]).toEqual({ start: '2028-02-01', end: '2028-02-29' });
    expect(before[2]).toEqual({ start: '2028-03-01', end: '2028-03-31' });
    expect(before[11]).toEqual({ start: '2028-12-01', end: '2028-12-30' });
  });
});

describe('a list of requests', () => {
  it('goes six at a time and keeps the order', async () => {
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
