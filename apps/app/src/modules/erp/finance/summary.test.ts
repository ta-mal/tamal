import { describe, expect, it } from 'vitest';
import { dayBars, isLoss, missingItems, periodRange, previousName, previousRange } from './summary';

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
  it('keeps the original payroll detail and action in Para revisar without a comparison', () => {
    const text = 'Falta la nómina de Norte del 30 de noviembre al 6 de diciembre';
    expect(missingItems([text, 'Falta el recibo de nómina'])).toEqual([
      { text, to: 'expenses' },
      { text: 'Falta el recibo de nómina', to: null },
    ]);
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
