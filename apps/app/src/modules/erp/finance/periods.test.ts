import { describe, expect, it } from 'vitest';
import {
  addDays,
  chartUnit,
  comparedPoints,
  comparedRange,
  comparisonGap,
  gapOf,
  sinceOf,
  customError,
  customRange,
  datesText,
  difference,
  parseDay,
  unevenDays,
} from './periods';
import type { StatementPeriod } from '@tamal/api-client';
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
    // the year still being typed
    expect(customError('0202-12-01', '2026-12-09', today)).toBe('missing');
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

describe('the shortcuts', () => {
  it('the week and the month before are whole ones, also across a year', () => {
    expect(periodRange('last-week', '2026-12-30')).toEqual(r('2026-12-21', '2026-12-27'));
    expect(periodRange('last-week', '2027-01-03')).toEqual(r('2026-12-21', '2026-12-27'));
    expect(periodRange('last-week', '2027-01-04')).toEqual(r('2026-12-28', '2027-01-03'));
    expect(periodRange('last-month', '2026-12-30')).toEqual(r('2026-11-01', '2026-11-30'));
    expect(periodRange('last-month', '2027-01-01')).toEqual(r('2026-12-01', '2026-12-31'));
    expect(periodRange('last-month', '2028-03-31')).toEqual(r('2028-02-01', '2028-02-29'));
  });
});

describe('the compared period', () => {
  const previous = (start: string, end: string) => comparedRange(r(start, end), 'previous');
  const year = (start: string, end: string) => comparedRange(r(start, end), 'year');
  it('from the 1st and longer than a week goes by date', () => {
    // running: the same days gone by
    expect(previous('2026-12-01', '2026-12-30')).toEqual(r('2026-11-01', '2026-11-30'));
    expect(previous('2026-12-01', '2026-12-08')).toEqual(r('2026-11-01', '2026-11-08'));
    expect(previous('2027-03-01', '2027-03-30')).toEqual(r('2027-02-01', '2027-02-28'));
    // several months: as many before
    expect(previous('2026-10-01', '2026-12-30')).toEqual(r('2026-07-01', '2026-09-30'));
    expect(previous('2026-01-01', '2026-12-30')).toEqual(r('2025-01-01', '2025-12-30'));
    expect(previous('2027-01-01', '2027-01-20')).toEqual(r('2026-12-01', '2026-12-20'));
  });
  it('a whole month goes against a whole month', () => {
    expect(previous('2026-11-01', '2026-11-30')).toEqual(r('2026-10-01', '2026-10-31'));
    expect(previous('2026-12-01', '2026-12-31')).toEqual(r('2026-11-01', '2026-11-30'));
    expect(previous('2028-03-01', '2028-03-31')).toEqual(r('2028-02-01', '2028-02-29'));
    expect(year('2029-02-01', '2029-02-28')).toEqual(r('2028-02-01', '2028-02-29'));
    expect(year('2028-02-01', '2028-02-29')).toEqual(r('2027-02-01', '2027-02-28'));
  });
  it('the rest goes by whole weeks, to the same weekdays', () => {
    expect(previous('2026-12-30', '2026-12-30')).toEqual(r('2026-12-23', '2026-12-23'));
    expect(previous('2026-12-28', '2026-12-30')).toEqual(r('2026-12-21', '2026-12-23'));
    // from the 1st, but a week or less
    expect(previous('2026-12-01', '2026-12-07')).toEqual(r('2026-11-24', '2026-11-30'));
    // ten days: two weeks back, so they do not touch
    expect(previous('2026-12-10', '2026-12-19')).toEqual(r('2026-11-26', '2026-12-05'));
    expect(year('2026-12-28', '2026-12-30')).toEqual(r('2025-12-29', '2025-12-31'));
    // week 53 of 2026 against week 53 weekdays before, across the year
    expect(year('2026-12-28', '2027-01-03')).toEqual(r('2025-12-29', '2026-01-04'));
  });
  it('last year never touches the period, nor asks for more than 366 days', () => {
    // 365 days from a day 2: 52 weeks back would share a day
    expect(year('2025-01-02', '2026-01-01')).toEqual(r('2023-12-28', '2024-12-26'));
    // from 1 January to the next one, the year before holds a 29 February: 367
    expect(year('2025-01-01', '2026-01-01')).toEqual(r('2024-01-01', '2024-12-31'));
    expect(previous('2025-01-01', '2026-01-01')).toEqual(r('2023-12-01', '2024-11-30'));
  });
});

describe('the difference', () => {
  it('is by total for the same days, or for whole months against as many', () => {
    expect(unevenDays(r('2026-12-28', '2026-12-30'), r('2026-12-21', '2026-12-23'))).toBeNull();
    expect(unevenDays(r('2027-03-01', '2027-03-31'), r('2027-02-01', '2027-02-28'))).toBeNull();
    expect(unevenDays(r('2028-01-01', '2028-12-31'), r('2027-01-01', '2027-12-31'))).toBeNull();
  });
  it('is per day for the rest', () => {
    // 28 days that are no month against a whole one
    expect(unevenDays(r('2026-11-02', '2026-11-29'), r('2026-10-01', '2026-10-31'))).toEqual([
      28, 31,
    ]);
    // March so far against all of February
    expect(unevenDays(r('2027-03-01', '2027-03-30'), r('2027-02-01', '2027-02-28'))).toEqual([
      30, 28,
    ]);
    // one month against two
    expect(unevenDays(r('2026-12-01', '2026-12-31'), r('2026-10-01', '2026-11-30'))).toEqual([
      31, 61,
    ]);
  });
  it('is said in whole pesos, rounded once and the same way up and down', () => {
    expect(difference(18_450_000, 17_120_000, null)).toBe(1_330_000);
    expect(difference(149, 0, null)).toBe(100);
    expect(difference(150, 0, null)).toBe(200);
    expect(difference(0, 150, null)).toBe(-200);
    // $2,800 in 28 days and $3,100 in 31 are both $100 a day
    expect(difference(280_000, 310_000, [28, 31])).toBe(0);
    // $1.4950 a day: rounded to centavos first it would be $1.50, and then $2
    expect(difference(299, 0, [2, 3])).toBe(100);
    expect(difference(-299, 0, [2, 3])).toBe(-100);
    // the same total in fewer days is more a day
    expect(difference(310_000, 310_000, [28, 31])).toBe(1_100);
  });
});

describe('how the dates and the comparison are said', () => {
  it('says the dates without repeating what both ends share', () => {
    expect(datesText(r('2025-12-01', '2025-12-15'))).toBe('1 – 15 dic 2025');
    expect(datesText(r('2026-01-01', '2026-12-20'))).toBe('1 ene – 20 dic 2026');
    expect(datesText(r('2025-12-01', '2026-01-15'))).toBe('1 dic 2025 – 15 ene 2026');
    expect(datesText(r('2026-12-20', '2026-12-20'))).toBe('20 dic 2026');
  });
});

describe('the chart', () => {
  it('goes by day up to 14 days, by week up to 14 calendar weeks, by month beyond', () => {
    expect(chartUnit(r('2026-12-01', '2026-12-14'))).toBe('day');
    expect(chartUnit(r('2026-12-01', '2026-12-15'))).toBe('week');
    // Monday to Sunday, 98 days: 14 weeks
    expect(chartUnit(r('2026-08-31', '2026-12-06'))).toBe('week');
    // 98 days too, but from a Tuesday they touch 15
    expect(chartUnit(r('2026-09-01', '2026-12-07'))).toBe('month');
  });
  const days = (from: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      start: addDays(from, i),
      lines: { net_sales: 1, net_profit: 0 },
    }));
  it('puts each compared day on its day of the period, and says which ones', () => {
    // December by week against November: 30 days, so the 31st has none
    const weeks = [
      r('2026-12-01', '2026-12-06'),
      r('2026-12-07', '2026-12-13'),
      r('2026-12-14', '2026-12-20'),
      r('2026-12-21', '2026-12-27'),
      r('2026-12-28', '2026-12-31'),
    ];
    expect(comparedPoints(weeks, 'week', days('2026-11-01', 30))).toEqual([
      { ...r('2026-11-01', '2026-11-06'), sales: 6 },
      { ...r('2026-11-07', '2026-11-13'), sales: 7 },
      { ...r('2026-11-14', '2026-11-20'), sales: 7 },
      { ...r('2026-11-21', '2026-11-27'), sales: 7 },
      { ...r('2026-11-28', '2026-11-30'), sales: 3 },
    ]);
  });
  it('a point with no compared day is null, never zero; the days left over are not drawn', () => {
    const now = days('2026-12-28', 3).map((d) => r(d.start, d.start));
    expect(comparedPoints(now, 'day', days('2026-12-01', 2)).map((p) => p?.sales)).toEqual([
      1,
      1,
      undefined,
    ]);
    expect(comparedPoints(now, 'day', days('2026-12-01', 9))).toHaveLength(3);
  });
  it('from the 1st, a month goes on a month, whatever they last', () => {
    const months = [
      r('2028-01-01', '2028-01-31'),
      r('2028-02-01', '2028-02-29'),
      r('2028-03-01', '2028-03-20'),
    ];
    expect(comparedPoints(months, 'month', days('2027-01-01', 79))).toEqual([
      { ...r('2027-01-01', '2027-01-31'), sales: 31 },
      { ...r('2027-02-01', '2027-02-28'), sales: 28 },
      { ...r('2027-03-01', '2027-03-20'), sales: 20 },
    ]);
  });
});

const NOTHING = {
  net_sales: 0,
  cost_of_goods: 0,
  waste_value: 0,
  inventory_shortage: 0,
  expenses: 0,
  payroll: 0,
  card_fees: 0,
  net_profit: 0,
};
describe('what is missing from either period', () => {
  const imported =
    'Sin costo de lo vendido ni comisiones del 1 al 15 de diciembre (ventas importadas de Soft Restaurant)';
  const total = (net_sales: number, cost_of_goods: number, card_fees: number, ...says: string[]) =>
    ({
      lines: { ...NOTHING, net_sales, cost_of_goods, card_fees },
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
  const payroll = 'Falta la nómina del 1 al 7 de diciembre';
  const whole = total(1000, 300, 20);
  it.each([
    'Falta la nómina de Norte del 7 al 13 de diciembre',
    'Falta la nómina del 30 de noviembre al 6 de diciembre',
    'Falta la nómina de Centro del 28 de diciembre de 2025 al 4 de enero de 2026',
  ])('warns once even for one location or several stretches: %s', (sentence) => {
    const partial = total(1000, 300, 20, 'Falta la receta', sentence);
    expect(gapOf(whole, partial)).toEqual({ gap: 'payroll', side: 'before' });
    expect(gapOf(total(1000, 300, 20, payroll, sentence), whole)).toEqual({
      gap: 'payroll',
      side: 'now',
    });
  });
  it('ignores other missing items, even ones mentioning payroll', () => {
    expect(
      gapOf(whole, total(1000, 300, 20, 'Falta la receta', 'Falta el recibo de nómina')),
    ).toBeNull();
  });
  it('gives missing costs and unavailable comparisons priority over payroll', () => {
    const partial = total(1000, 300, 20, payroll);
    expect(gapOf(total(1000, 300, 20, payroll, imported), partial)).toEqual({
      gap: 'part-costs',
      side: 'now',
    });
    expect(gapOf(partial, total(1000, 0, 0, payroll, imported))).toEqual({
      gap: 'no-costs',
      side: 'before',
    });
    expect(gapOf(partial, total(0, 0, 0, payroll))).toEqual({ gap: 'no-data', side: 'before' });
  });
  it('does not treat missing payroll or missing recipes as a blocking gap', () => {
    expect(comparisonGap(total(1000, 300, 20, payroll))).toBeNull();
    // no costs but nothing imported: recipes are missing, which the screen says elsewhere
    expect(comparisonGap(total(1000, 0, 0))).toBeNull();
  });
  it('tells a period with nothing recorded from one that only sold nothing', () => {
    expect(comparisonGap(total(0, 0, 0))).toBe('no-data');
    // the API asks for the payroll of days before the restaurant used Tamal too
    expect(comparisonGap(total(0, 0, 0, 'Falta la nómina del 1 al 7 de diciembre'))).toBe(
      'no-data',
    );
    const rent = total(0, 0, 0);
    Object.assign(rent.lines, { expenses: 900, net_profit: -900 });
    expect(comparisonGap(rent)).toBe('no-sales');
  });
  it('costs missing on this side stop the comparison too, and it says which side', () => {
    const sr = total(1000, 0, 0, imported);
    expect(gapOf(sr, whole)).toEqual({ gap: 'no-costs', side: 'now' });
    expect(gapOf(whole, sr)).toEqual({ gap: 'no-costs', side: 'before' });
    expect(gapOf(whole, whole)).toBeNull();
    // nothing sold yet is a figure, not a gap
    expect(gapOf(total(0, 0, 0), whole)).toBeNull();
  });
  describe('since when there is data (#2233)', () => {
    const november = r('2026-11-01', '2026-11-30');
    const december = r('2026-12-01', '2026-12-30');
    const against = (before: StatementPeriod, since: string | null | undefined, now = whole) =>
      gapOf(now, before, since, { now: december, before: november });
    const costsOnly = () => {
      const period = total(0, 0, 0);
      Object.assign(period.lines, { payroll: 900, net_profit: -900 });
      return period;
    };
    it('without the date it is as before: zeros read as no history', () => {
      for (const since of [null, undefined]) {
        expect(against(total(0, 0, 0), since)).toEqual({ gap: 'no-data', side: 'before' });
        expect(against(whole, since)).toBeNull();
      }
    });
    it('a period that starts before the date is not compared, and says the date', () => {
      const partial = { gap: 'part-history', side: 'before', since: '2026-11-15' };
      expect(against(whole, '2026-11-15')).toEqual(partial);
      // it goes before missing costs and payroll: one notice
      expect(against(total(1000, 0, 0, payroll, imported), '2026-11-15')).toEqual(partial);
      // only a courtesy on its first day
      expect(against(total(0, 0, 0), '2026-11-15')).toEqual(partial);
      expect(against(whole, '2026-11-02')?.gap).toBe('part-history');
      expect(against(whole, '2026-11-01')).toBeNull();
    });
    it('with a branch that opened in between, the growth would be only its: it says the date', () => {
      expect(against(whole, '2026-12-10')).toEqual({
        gap: 'part-history',
        side: 'before',
        since: '2026-12-10',
      });
    });
    it('the older period is the one looked at, whichever side it is on', () => {
      const dates = { now: november, before: december };
      expect(gapOf(whole, whole, '2026-11-15', dates)).toEqual({
        gap: 'part-history',
        side: 'now',
        since: '2026-11-15',
      });
      expect(gapOf(total(0, 0, 0), whole, '2026-12-01', dates)).toEqual({
        gap: 'no-data',
        side: 'now',
      });
      expect(gapOf(total(0, 0, 0), whole, '2026-10-01', dates)).toBeNull();
    });
    it('a period before the date with nothing has no data; with costs it has no sales', () => {
      expect(against(total(0, 0, 0), '2026-12-01')).toEqual({ gap: 'no-data', side: 'before' });
      expect(against(costsOnly(), '2026-12-01')).toEqual({ gap: 'no-sales', side: 'before' });
    });
    it('a period without sales inside the history was closed: no sales, never a zero', () => {
      for (const closed of [total(0, 0, 0), costsOnly(), total(0, 0, 0, payroll, imported)])
        expect(against(closed, '2026-01-01')).toEqual({ gap: 'no-sales', side: 'before' });
    });
    it('counts every branch open by the end of either period', () => {
      expect(sinceOf('2026-11-15', '2026-12-10')).toBe('2026-12-10');
      expect(sinceOf('2026-12-10', null)).toBe('2026-12-10');
      expect(sinceOf(undefined, null)).toBeNull();
    });
    it('the rest of the gaps stay inside the history', () => {
      expect(against(total(1000, 0, 0, imported), '2026-01-01')?.gap).toBe('no-costs');
      expect(against(total(1000, 300, 20, payroll), '2026-01-01')?.gap).toBe('payroll');
    });
  });
});
