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
  it('links the purchases to capture as an expense too', () => {
    expect(
      missingItems([
        '$120 de compras sin insumo no se restan: captúralas como gasto',
        '2 cuentas en revisión no suman ventas ni costos',
        '$1,250 de ventas sin receta: su costo cuenta como $0',
      ]).map((m) => m.to),
    ).toEqual(['expenses', null, null]);
  });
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

const lines = (
  net_sales: number,
  cost: number,
  pay: number,
  exp: number,
  fees: number,
  waste = 0,
  shortage = 0,
) => ({
  net_sales,
  cost_of_goods: cost,
  waste_value: waste,
  inventory_shortage: shortage,
  payroll: pay,
  expenses: exp,
  card_fees: fees,
  net_profit: net_sales - cost - waste - shortage - pay - exp - fees,
});

describe('dayBars', () => {
  const day = (start: string, net_sales: number, net_profit: number) => ({
    start,
    lines: { net_sales, net_profit },
  });
  const periods = [
    day('2026-12-14', 900, 100),
    day('2026-12-15', 0, -50),
    day('2026-12-16', 1200, 300),
  ];

  it('a week has 7 places, Monday to Sunday, today as Hoy', () => {
    const bars = dayBars(periods, '2026-12-16', 'week', '2026-12-14');
    expect(bars.map((b) => b.label)).toEqual(['Lun', 'Mar', 'Hoy', 'Jue', 'Vie', 'Sáb', 'Dom']);
    expect(bars.map((b) => b.sales)).toEqual([900, 0, 1200, null, null, null, null]);
    expect(bars.map((b) => b.profit)).toEqual([100, -50, 300, null, null, null, null]);
  });
  it('on a Monday only the first place has a figure', () => {
    const bars = dayBars(periods.slice(0, 1), '2026-12-14', 'week', '2026-12-14');
    expect(bars).toHaveLength(7);
    expect(bars.filter((b) => b.sales !== null).map((b) => b.date)).toEqual(['2026-12-14']);
  });
  it('on a Sunday every place is a day of the week', () => {
    const week = Array.from({ length: 7 }, (_, i) => day(`2026-12-${14 + i}`, i, i));
    const bars = dayBars(week, '2026-12-20', 'week', '2026-12-14');
    expect(bars).toHaveLength(7);
    expect(bars.at(-1)).toMatchObject({ date: '2026-12-20', label: 'Hoy', sales: 6 });
    expect(bars.every((b) => b.sales !== null)).toBe(true);
  });
  it('a day after today has no figure even if the statement lists it', () => {
    const bars = dayBars(periods, '2026-12-15', 'week', '2026-12-14');
    expect(bars[2]).toMatchObject({ sales: null, profit: null });
  });
  it('a month has one bar per day so far, labelled every fifth day', () => {
    const month = Array.from({ length: 12 }, (_, i) =>
      day(`2026-12-${String(i + 1).padStart(2, '0')}`, 1, 1),
    );
    const bars = dayBars(month, '2026-12-12', 'month', '2026-12-01');
    expect(bars.map((b) => b.label).join('|')).toBe(
      ['1', '', '', '', '5', '', '', '', '', '10', '', ''].join('|'),
    );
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
  it('counts waste with the supplies, so the parts still add up', () => {
    const s = salesSplit(lines(1_000_000, 350_000, 180_000, 100_000, 20_000, 10_000));
    expect(s?.parts[0]).toEqual({ key: 'supplies', centavos: 360_000, pct: '36.0' });
    expect(s?.parts.reduce((a, p) => a + p.centavos, 0)).toBe(1_000_000);
  });
  it('counts the inventory shortage with the supplies too', () => {
    const s = salesSplit(lines(1_000_000, 350_000, 180_000, 100_000, 20_000, 10_000, 8_000));
    expect(s?.parts[0]).toEqual({ key: 'supplies', centavos: 368_000, pct: '36.8' });
    expect(s?.parts.reduce((a, p) => a + p.centavos, 0)).toBe(1_000_000);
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
