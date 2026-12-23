import { describe, expect, it } from 'vitest';
import {
  chartUnit,
  comparedRange,
  comparison,
  comparisonGap,
  compareBars,
  customRange,
  customError,
  datesText,
  latestOtherStart,
  parseDay,
  withPrevious,
} from './periods';
import type { Dashboard, StatementPeriod } from '@tamal/api-client';
import { periodRange } from './summary';

const r = (start: string, end: string) => ({ start, end });

describe('dates from the address bar', () => {
  it('takes only real dates', () => {
    expect(parseDay('2026-02-28')).toBe('2026-02-28');
    expect(parseDay('2026-02-29')).toBeNull();
    expect(parseDay('2028-02-29')).toBe('2028-02-29');
    expect(parseDay('26-1-1')).toBeNull();
    expect(parseDay('hoy')).toBeNull();
  });
  it('takes chosen dates up to 366 days, never 367, backwards or in the future', () => {
    const today = '2026-12-22';
    expect(customError('2025-12-22', '2026-12-22', today)).toBeNull();
    expect(customError('2025-12-21', '2026-12-22', today)).toBe('long');
    expect(customError('2026-12-10', '2026-12-09', today)).toBe('order');
    expect(customError('2026-12-10', '2026-12-23', today)).toBe('future');
    expect(customError('', '2026-12-09', today)).toBe('missing');
    expect(customRange('2025-12-21', '2026-12-22', today)).toBeNull();
    expect(customRange('2025-12-01', '2026-01-15', today)).toEqual(r('2025-12-01', '2026-01-15'));
  });
});

describe('the periods', () => {
  it('a year runs from 1 January to today', () => {
    expect(periodRange('year', '2026-12-22')).toEqual(r('2026-01-01', '2026-12-22'));
    expect(periodRange('year', '2027-01-01')).toEqual(r('2027-01-01', '2027-01-01'));
  });
});

describe('the compared period', () => {
  it('the previous period keeps the rule of the API', () => {
    expect(comparedRange('week', r('2026-12-21', '2026-12-22'), 'previous')).toEqual(
      r('2026-12-14', '2026-12-15'),
    );
  });
  it('last year: a day and a week go back 364 days, to the same weekday', () => {
    expect(comparedRange('day', r('2026-12-22', '2026-12-22'), 'year')).toEqual(
      r('2025-12-23', '2025-12-23'),
    );
    expect(comparedRange('week', r('2026-12-21', '2026-12-22'), 'year')).toEqual(
      r('2025-12-22', '2025-12-23'),
    );
  });
  it('last year: month, year and chosen dates use the same dates, 29 February the 28th', () => {
    expect(comparedRange('month', r('2028-02-01', '2028-02-29'), 'year')).toEqual(
      r('2027-02-01', '2027-02-28'),
    );
    expect(comparedRange('year', r('2026-01-01', '2026-12-22'), 'year')).toEqual(
      r('2025-01-01', '2025-12-22'),
    );
    expect(comparedRange('custom', r('2025-12-01', '2026-01-15'), 'year')).toEqual(
      r('2024-12-01', '2025-01-15'),
    );
  });
  it('last year never asks for more than 366 days', () => {
    // 1 Jan 2025 - 1 Jan 2026 is 366 days; the same dates a year before hold a 29 February: 367
    expect(comparedRange('custom', r('2025-01-01', '2026-01-01'), 'year')).toEqual(
      r('2024-01-01', '2024-12-31'),
    );
  });
  it('other dates: the chosen start and the same number of days', () => {
    expect(comparedRange('custom', r('2026-12-01', '2026-12-15'), 'other', '2024-12-01')).toEqual(
      r('2024-12-01', '2024-12-15'),
    );
    expect(latestOtherStart(r('2026-12-01', '2026-12-15'), '2026-12-22')).toBe('2026-12-08');
  });
});

describe('how the dates and the comparison are said', () => {
  it('says the dates without repeating what both ends share', () => {
    expect(datesText(r('2025-12-01', '2025-12-15'))).toBe('1 – 15 dic 2025');
    expect(datesText(r('2026-01-01', '2026-12-20'))).toBe('1 ene – 20 dic 2026');
    expect(datesText(r('2025-12-01', '2026-01-15'))).toBe('1 dic 2025 – 15 ene 2026');
    expect(datesText(r('2026-12-20', '2026-12-20'))).toBe('20 dic 2026');
  });
  it('names the real thing', () => {
    const week = r('2026-12-21', '2026-12-22');
    expect(comparison('week', week, 'previous')).toMatchObject({
      name: 'la semana pasada',
      tag: null,
      head: { current: 'Esta semana', previous: 'Semana pasada' },
    });
    expect(comparison('week', week, 'year')).toMatchObject({
      name: '2025',
      tag: '2025',
      head: { current: '2026', previous: '2025' },
    });
    // a chosen week of the past is not "la semana pasada"
    expect(comparison('custom', r('2026-11-02', '2026-11-08'), 'previous').name).toBe(
      '26 oct – 1 nov 2026',
    );
    expect(
      comparison('custom', r('2026-12-01', '2026-12-15'), 'other', '2024-12-01'),
    ).toMatchObject({ name: '1 – 15 dic 2024', tag: '1 – 15 dic 2024' });
    // dates across two years cannot be called by one year
    expect(comparison('custom', r('2025-12-01', '2026-01-15'), 'year').name).toBe(
      '1 dic 2024 – 15 ene 2025',
    );
  });
});

describe('the chart', () => {
  it('goes by day up to 31 days, by week up to 92, by month beyond', () => {
    expect(chartUnit(r('2026-10-01', '2026-10-31'))).toBe('day');
    expect(chartUnit(r('2026-10-01', '2026-11-01'))).toBe('week');
    expect(chartUnit(r('2026-09-01', '2026-12-01'))).toBe('week');
    expect(chartUnit(r('2026-09-01', '2026-12-02'))).toBe('month');
  });
  const day = (start: string, net_sales: number) => ({
    start,
    lines: { net_sales, net_profit: net_sales / 10 },
  });
  it('adds the days of each month, last year by its calendar month', () => {
    const bars = compareBars({
      range: r('2028-02-01', '2028-03-01'),
      now: [day('2028-02-28', 10), day('2028-02-29', 20), day('2028-03-01', 30)],
      compared: r('2027-02-01', '2027-03-01'),
      before: [day('2027-02-28', 1), day('2027-03-01', 2)],
      mode: 'year',
      period: 'custom',
      unit: 'month',
    });
    expect(bars.map((b) => [b.label, b.sales, b.pastSales])).toEqual([
      ['Feb', 30, 1],
      ['Mar', 30, 2],
    ]);
  });
  it('other dates go by their place in the period', () => {
    const bars = compareBars({
      range: r('2026-12-07', '2026-12-20'),
      now: [day('2026-12-07', 5), day('2026-12-14', 7)],
      compared: r('2024-03-01', '2024-03-14'),
      before: [day('2024-03-01', 1), day('2024-03-08', 2), day('2024-03-09', 3)],
      mode: 'other',
      period: 'custom',
      unit: 'week',
    });
    expect(bars.map((b) => [b.label, b.sales, b.pastSales, b.profit, b.pastProfit])).toEqual([
      ['7 dic', 5, 1, 0.5, 0.1],
      ['14 dic', 7, 5, 0.7, 0.5],
    ]);
  });
  it('has no past figures without a compared period', () => {
    const [bar] = compareBars({
      range: r('2026-01-01', '2026-01-31'),
      now: [day('2026-01-05', 5)],
      unit: 'month',
      period: 'year',
      mode: 'previous',
    });
    expect(bar).toMatchObject({ label: 'Ene', sales: 5, pastSales: null });
  });
});

describe('a comparison that is not the previous period', () => {
  const metric = (value: number) => ({ value, previous: 1, change_pct: '1.0000' });
  const dash = (sales: number, profit: number, margin: string | null) =>
    ({
      net_sales: metric(sales),
      net_profit: metric(profit),
      tickets: metric(10),
      average_ticket: metric(sales / 10),
      gross_margin_pct: { value: margin, previous: '1.0000' },
    }) as unknown as Dashboard;
  it('takes the compared call as the previous figures, with the change the API would say', () => {
    const d = withPrevious(dash(3000, 500, '60.0000'), dash(2000, -100, '55.0000'));
    expect(d.net_sales).toEqual({ value: 3000, previous: 2000, change_pct: '50.0000' });
    expect(d.net_profit).toEqual({ value: 500, previous: -100, change_pct: '600.0000' });
    expect(d.gross_margin_pct).toEqual({ value: '60.0000', previous: '55.0000' });
    expect(withPrevious(dash(3000, 500, null), dash(0, 0, null)).net_sales.change_pct).toBeNull();
  });
});

describe('a compared period without costs', () => {
  const imported =
    'Sin costo de lo vendido ni comisiones del 1 al 15 de diciembre (ventas importadas de Soft Restaurant)';
  const total = (net_sales: number, cost_of_goods: number, card_fees: number, ...says: string[]) =>
    ({
      lines: { net_sales, cost_of_goods, card_fees },
      quality: { missing_es: says },
    }) as unknown as StatementPeriod;
  it('is recognised by the sentence of its imported days', () => {
    expect(comparisonGap(total(1000, 0, 0, imported))).toBe('no-costs');
    // one branch of several says its name in the sentence
    const named = imported.replace('comisiones ', 'comisiones de Centro ');
    expect(comparisonGap(total(1000, 0, 0, named))).toBe('no-costs');
  });
  it('with days of both kinds is still without costs, and says only part', () => {
    expect(comparisonGap(total(1000, 300, 0, imported))).toBe('part-costs');
    expect(comparisonGap(total(1000, 0, 20, imported))).toBe('part-costs');
  });
  it('compares everything when all its days have costs', () => {
    expect(
      comparisonGap(total(1000, 300, 20, 'Falta la nómina del 1 al 7 de diciembre')),
    ).toBeNull();
    // no costs but nothing imported: recipes are missing, which the screen says elsewhere
    expect(comparisonGap(total(1000, 0, 0))).toBeNull();
  });
  it('says when nothing was sold, and when it could not be asked', () => {
    expect(comparisonGap(total(0, 0, 0))).toBe('no-sales');
    expect(comparisonGap(null)).toBe('unknown');
  });
});
