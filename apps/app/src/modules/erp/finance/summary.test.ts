import { describe, expect, it } from 'vitest';
import {
  compareMoney,
  comparePoints,
  dayBars,
  isLoss,
  missingItems,
  periodRange,
  previousName,
  previousRange,
  salesSplit,
  splitOf100,
  sumProfit,
} from './summary';

describe('periodRange', () => {
  it('day is the business date', () => {
    expect(periodRange('day', '2026-12-19')).toEqual({ start: '2026-12-19', end: '2026-12-19' });
  });
  it('week is Monday to the business date', () => {
    expect(periodRange('week', '2026-12-19')).toEqual({ start: '2026-12-14', end: '2026-12-19' });
    expect(periodRange('week', '2026-12-14')).toEqual({ start: '2026-12-14', end: '2026-12-14' });
    expect(periodRange('week', '2026-12-20')).toEqual({ start: '2026-12-14', end: '2026-12-20' });
  });
  it('month is the 1st to the business date', () => {
    expect(periodRange('month', '2026-12-19')).toEqual({ start: '2026-12-01', end: '2026-12-19' });
  });
  it('a week crossing a month still starts on Monday', () => {
    expect(periodRange('week', '2026-12-02')).toEqual({ start: '2026-11-30', end: '2026-12-02' });
  });
});

// The same table as `apps/api/tests/v1/test_dashboard_rules.py` (PREVIOUS): keep them equal.
const PREVIOUS: [string, string, string, string][] = [
  ['2026-12-19', '2026-12-19', '2026-12-12', '2026-12-12'],
  ['2026-12-01', '2026-12-01', '2026-11-24', '2026-11-24'],
  ['2026-12-14', '2026-12-19', '2026-12-07', '2026-12-12'],
  ['2026-12-14', '2026-12-20', '2026-12-07', '2026-12-13'],
  ['2026-06-01', '2026-06-07', '2026-05-25', '2026-05-31'],
  ['2026-12-01', '2026-12-19', '2026-11-01', '2026-11-19'],
  ['2026-12-01', '2026-12-31', '2026-11-01', '2026-11-30'],
  ['2026-03-01', '2026-03-31', '2026-02-01', '2026-02-28'],
  ['2027-01-01', '2027-01-15', '2026-12-01', '2026-12-15'],
  ['2026-12-02', '2026-12-19', '2026-11-14', '2026-12-01'],
  ['2026-12-14', '2026-12-21', '2026-12-06', '2026-12-13'],
  ['2026-12-15', '2026-12-24', '2026-12-05', '2026-12-14'],
];

describe('previousRange', () => {
  it.each(PREVIOUS)('%s..%s compares to %s..%s', (start, end, pStart, pEnd) => {
    expect(previousRange({ start, end })).toEqual({ start: pStart, end: pEnd });
  });
});

describe('previousName', () => {
  it('names the window the way a person says it', () => {
    expect(previousName({ start: '2026-12-19', end: '2026-12-19' })).toBe('el sábado pasado');
    expect(previousName({ start: '2026-12-14', end: '2026-12-19' })).toBe('la semana pasada');
    expect(previousName({ start: '2026-12-01', end: '2026-12-19' })).toBe('el mes pasado');
    expect(previousName({ start: '2026-12-02', end: '2026-12-19' })).toBe('el periodo anterior');
  });
});

describe('compareMoney', () => {
  it('income that grew is good, with a plus sign and an up arrow', () => {
    expect(compareMoney(5_065_000, 4_165_000, 'income')).toEqual({
      direction: 'up',
      tone: 'good',
      sign: '+',
      amount: 900_000,
    });
  });
  it('income that fell asks for a look, never loss red', () => {
    expect(compareMoney(4_000_000, 5_000_000, 'income')).toEqual({
      direction: 'down',
      tone: 'watch',
      sign: '−',
      amount: 1_000_000,
    });
  });
  it('a cost that went up asks for a look; one that went down is good', () => {
    expect(compareMoney(5_593_000, 5_295_000, 'cost').tone).toBe('watch');
    expect(compareMoney(5_000_000, 5_295_000, 'cost').tone).toBe('good');
    expect(compareMoney(5_000_000, 5_295_000, 'cost').direction).toBe('down');
  });
  it('no change is neutral with no sign', () => {
    expect(compareMoney(100, 100, 'income')).toEqual({
      direction: 'same',
      tone: 'neutral',
      sign: '',
      amount: 0,
    });
  });
  it('a loss that shrank is up', () => {
    expect(compareMoney(-1_000, -5_000, 'income')).toMatchObject({
      direction: 'up',
      amount: 4_000,
    });
  });
  it('no previous figure is neutral', () => {
    expect(compareMoney(100, null, 'income').tone).toBe('neutral');
  });
});

describe('comparePoints', () => {
  it('margin up is good, in points with one decimal', () => {
    expect(comparePoints('70.0', '69.1')).toEqual({
      direction: 'up',
      tone: 'good',
      sign: '+',
      points: '0.9',
    });
  });
  it('margin down asks for a look', () => {
    expect(comparePoints('66', '67')).toMatchObject({
      direction: 'down',
      tone: 'watch',
      points: '1.0',
    });
  });
  it('subtracts the values as shown, at one decimal', () => {
    // 70.04 shows 70.0 and 69.96 shows 70.0: no change, not +0.1
    expect(comparePoints('70.04', '69.96').direction).toBe('same');
    expect(comparePoints('70.05', '69.94').points).toBe('0.2');
  });
  it('missing values compare to nothing', () => {
    expect(comparePoints(null, '67').tone).toBe('neutral');
    expect(comparePoints('70', null).tone).toBe('neutral');
  });
});

describe('isLoss', () => {
  it('is a profit below zero', () => {
    expect(isLoss(-1)).toBe(true);
    expect(isLoss(0)).toBe(false);
    expect(isLoss(5_065_000)).toBe(false);
  });
});

describe('missingItems', () => {
  it('links only the missing payroll to the expenses section', () => {
    expect(
      missingItems([
        'Falta la nómina del 1 al 7 de diciembre',
        'Falta la nómina de Norte del 7 al 13 de diciembre',
        'Sin costo de lo vendido ni comisiones del 1 al 15 de octubre (ventas importadas de Soft Restaurant)',
        'Margen poco confiable: 12 % de las ventas no tiene receta',
      ]).map((m) => m.to),
    ).toEqual(['expenses', 'expenses', null, null]);
  });
});

const lines = (net_sales: number, cost: number, pay: number, exp: number, fees: number) => ({
  net_sales,
  cost_of_goods: cost,
  payroll: pay,
  expenses: exp,
  card_fees: fees,
  net_profit: net_sales - cost - pay - exp - fees,
});

describe('splitOf100', () => {
  const total = (p: ReturnType<typeof splitOf100>) =>
    p === null ? null : p.supplies + p.payroll + p.expenses + p.fees + p.profit;
  it('adds up to 100 with the remainder on the profit line', () => {
    const p = splitOf100(lines(18450000, 6280000, 1600000, 2400000, 310000));
    expect(total(p)).toBe(100);
    expect(p).toMatchObject({ supplies: 34, payroll: 9, expenses: 13, fees: 2, profit: 42 });
  });
  it.each([
    [300, 100, 100, 100, 0],
    [700, 100, 100, 100, 100],
    [999, 333, 333, 333, 0],
    [1, 0, 0, 0, 0],
    [3, 1, 1, 0, 0],
  ])('awkward rounding %j still adds up', (sales, a, b, c, d) => {
    expect(total(splitOf100(lines(sales, a, b, c, d)))).toBe(100);
  });
  it('never turns a profit into a negative line by rounding', () => {
    const p = splitOf100(lines(1000, 249, 249, 249, 249 - 0)); // profit 4 of 1000
    expect(p?.profit).toBeGreaterThanOrEqual(0);
    expect(total(p)).toBe(100);
  });
  it('takes the excess off the largest cost when rounding would make a profit negative', () => {
    expect(splitOf100(lines(200, 197, 1, 1, 1))).toEqual({
      supplies: 97,
      payroll: 1,
      expenses: 1,
      fees: 1,
      profit: 0,
    });
  });
  it.each([
    [10000, 2449, 2449, 2449, 2654],
    [1000, 251, 251, 251, 251],
  ])('a real loss never reads as a profit by rounding %j', (sales, a, b, c, d) => {
    const p = splitOf100(lines(sales, a, b, c, d));
    expect(p?.profit).toBeLessThan(0);
    expect(total(p)).toBe(100);
  });
  it('a loss is a negative profit line', () => {
    const p = splitOf100(lines(1000, 600, 300, 200, 0));
    expect(p?.profit).toBe(-10);
    expect(total(p)).toBe(100);
  });
  it('is null without sales', () => {
    expect(splitOf100(lines(0, 0, 0, 0, 0))).toBeNull();
  });
});

describe('dayBars', () => {
  const day = (start: string, net_profit: number) => ({ start, end: start, lines: { net_profit } });
  const periods = [day('2026-12-14', 100), day('2026-12-15', -50), day('2026-12-16', 300)];
  it('one bar per period with its short weekday, today as Hoy', () => {
    const bars = dayBars(periods, '2026-12-16', 'week');
    expect(bars.map((b) => [b.date, b.label, b.profit, b.today])).toEqual([
      ['2026-12-14', 'Lun', 100, false],
      ['2026-12-15', 'Mar', -50, false],
      ['2026-12-16', 'Hoy', 300, true],
    ]);
  });
  it('the bars add up to the statement total', () => {
    expect(sumProfit(dayBars(periods, '2026-12-16', 'week'))).toBe(350);
  });
  it('month labels every fifth day with the day number', () => {
    const month = Array.from({ length: 12 }, (_, i) =>
      day(`2026-12-${String(i + 1).padStart(2, '0')}`, 1),
    );
    expect(
      dayBars(month, '2026-12-12', 'month')
        .map((b) => b.label)
        .join('|'),
    ).toBe(['1', '', '', '', '5', '', '', '', '', '10', '', ''].join('|'));
  });
});

describe('salesSplit', () => {
  it('says each part as % of sales with one decimal', () => {
    const s = salesSplit(lines(1_000_000, 355_000, 179_000, 100_000, 28_000));
    expect(s?.loss).toBe(false);
    expect(s?.parts.map((p) => [p.key, p.pct])).toEqual([
      ['supplies', '35.5'],
      ['payroll', '17.9'],
      ['expenses', '10.0'],
      ['fees', '2.8'],
      ['profit', '33.8'],
    ]);
  });
  it('a loss is its own part with what was lost, and no profit', () => {
    const s = salesSplit(lines(1000, 600, 300, 200, 0));
    expect(s?.loss).toBe(true);
    expect(s?.parts.at(-1)).toEqual({ key: 'loss', centavos: 100, pct: '10.0' });
    expect(s?.parts.map((p) => p.key)).not.toContain('profit');
  });
  it('is null without sales', () => {
    expect(salesSplit(lines(0, 0, 0, 0, 0))).toBeNull();
  });
});
