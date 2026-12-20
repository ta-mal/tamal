import { describe, expect, it } from 'vitest';
import type { StatementLines } from '@tamal/api-client';
import { compareMoney } from './summary';
import { headers, statementRows } from './statementRows';

// plain numbers stand for the API's branded centavos
const lines = (o: Record<string, unknown> = {}): StatementLines =>
  ({
    net_sales: 18_450_000,
    cost_of_goods: 6_280_000,
    gross_profit: 12_170_000,
    expenses_by_category: [
      { category_id: 'a', name: 'Renta', amount: 700_000 },
      { category_id: 'b', name: 'Luz', amount: 151_662 },
    ],
    expenses: 851_662,
    payroll: 2_850_000,
    card_fees: 310_000,
    net_profit: 8_038_338,
    net_margin_pct: '43.6',
    tips: 0,
    discounts: 0,
    waste_value: 0,
    ...o,
  }) as unknown as StatementLines;
const previous = lines({
  net_sales: 17_120_000,
  cost_of_goods: 5_650_000,
  gross_profit: 11_470_000,
  net_profit: 7_900_000,
  expenses_by_category: [{ category_id: 'a', name: 'Renta', amount: 800_000 }],
  expenses: 800_000,
});

describe('statementRows', () => {
  const rows = statementRows(lines(), previous);
  const row = (key: string) => rows.find((r) => r.key === key);

  it('give each line its whole pesos of every $100, the costs and profit adding up to 100', () => {
    const of = (k: string) => row(k)?.of100 ?? 0;
    expect(of('net_sales')).toBe(100);
    expect(
      of('cost_of_goods') + of('expenses') + of('payroll') + of('card_fees') + of('net_profit'),
    ).toBe(100);
    expect(of('gross_profit')).toBe(100 - of('cost_of_goods'));
    expect(statementRows(lines({ net_sales: 0 }), previous)[0]?.of100).toBeNull();
  });

  it('are the statement lines in P&L order, ending in Ganancia', () => {
    expect(rows.map((r) => r.label)).toEqual([
      'Ventas',
      'Insumos',
      'Margen bruto',
      'Gastos',
      'Nómina',
      'Comisiones de tarjeta',
      'Ganancia',
    ]);
  });
  it('Ganancia is the API net profit, exactly', () => {
    expect(row('net_profit')?.value).toBe(8_038_338);
  });
  it('income up is good (+), a cost up asks for a look (amber), a cost down is good', () => {
    expect(row('net_sales')?.change).toMatchObject({ tone: 'good', sign: '+', amount: 1_330_000 });
    expect(row('cost_of_goods')?.change).toMatchObject({ tone: 'watch', sign: '+' });
    expect(row('expenses')?.change).toMatchObject({ tone: 'watch', sign: '+', amount: 51_662 });
    expect(
      statementRows(lines({ payroll: 100 }), lines({ payroll: 300 }))[4]?.change,
    ).toMatchObject({
      tone: 'good',
      sign: '−',
      amount: 200,
    });
  });
  it('shows each line as a share of sales, one decimal', () => {
    expect(row('net_sales')?.pct).toBe('100.0');
    expect(row('cost_of_goods')?.pct).toBe('34.0');
    expect(row('net_profit')?.pct).toBe('43.6');
  });
  it('writes a negative share with the same minus as the money', () => {
    expect(statementRows(lines({ net_profit: -250_000 }), previous)[6]?.pct).toBe('−1.4');
  });
  it('has no share without sales', () => {
    expect(statementRows(lines({ net_sales: 0 }), lines())[0]?.pct).toBeNull();
  });
  it('only Gastos expands, into the categories, each against the previous one', () => {
    expect(rows.filter((r) => r.detail.length > 0).map((r) => r.key)).toEqual(['expenses']);
    expect(row('expenses')?.detail).toEqual([
      {
        key: 'a',
        label: 'Renta',
        value: 700_000,
        previous: 800_000,
        change: compareMoney(700_000, 800_000, 'cost'),
      },
      {
        key: 'b',
        label: 'Luz',
        value: 151_662,
        previous: 0,
        change: compareMoney(151_662, 0, 'cost'),
      },
    ]);
  });
  it('a negative Ganancia is a loss, the only one', () => {
    const lost = statementRows(lines({ net_profit: -250_000 }), previous);
    expect(lost.filter((r) => r.loss).map((r) => r.key)).toEqual(['net_profit']);
    expect(rows.some((r) => r.loss)).toBe(false);
  });
});

describe('Gastos detail', () => {
  it('adds up to both periods, including a category only the previous one had', () => {
    const before = lines({
      expenses_by_category: [
        { category_id: 'a', name: 'Renta', amount: 800_000 },
        { category_id: 'c', name: 'Plomero', amount: 120_000 },
      ],
      expenses: 920_000,
    });
    const gastos = statementRows(lines(), before).find((r) => r.key === 'expenses');
    const detail = gastos?.detail ?? [];
    expect(detail.map((d) => d.label)).toEqual(['Renta', 'Luz', 'Plomero']);
    expect(detail.reduce((n, d) => n + d.value, 0)).toBe(851_662);
    expect(detail.reduce((n, d) => n + d.previous, 0)).toBe(920_000);
    expect(detail[2]).toMatchObject({ value: 0, change: compareMoney(0, 120_000, 'cost') });
    expect(detail[2]?.change.tone).toBe('good');
  });
});

describe('headers', () => {
  it('name the period and the previous one', () => {
    expect(headers('week', { start: '2026-11-30', end: '2026-12-01' })).toEqual({
      current: 'Esta semana',
      previous: 'Semana pasada',
    });
    expect(headers('month', { start: '2026-12-01', end: '2026-12-10' }).previous).toBe(
      'Mes pasado',
    );
    expect(headers('day', { start: '2026-12-01', end: '2026-12-01' })).toEqual({
      current: 'Hoy',
      previous: 'Martes pasado',
    });
  });
});
