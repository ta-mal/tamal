import { describe, expect, it } from 'vitest';
import type { StatementLines } from '@tamal/api-client';
import { breakEven, type Kinds, headers, primeCost, statementRows } from './statement';

// plain numbers stand for the API's branded centavos
const lines = (o: Record<string, unknown> = {}): StatementLines =>
  ({
    net_sales: 1_000_000,
    cost_of_goods: 350_000,
    waste_value: 10_000,
    inventory_shortage: 0,
    gross_profit: 640_000,
    expenses_by_category: [
      { category_id: 'rent', name: 'Renta', amount: 100_000 },
      { category_id: 'clean', name: 'Limpieza', amount: 30_000 },
      { category_id: 'ghost', name: 'Otro', amount: 20_000 },
    ],
    expenses: 150_000,
    payroll: 180_000,
    card_fees: 20_000,
    card_fees_by_terminal: [],
    net_profit: 290_000,
    ...o,
  }) as unknown as StatementLines;
const before = lines({
  net_sales: 900_000,
  cost_of_goods: 300_000,
  waste_value: 5_000,
  gross_profit: 595_000,
  expenses_by_category: [
    { category_id: 'rent', name: 'Renta', amount: 90_000 },
    { category_id: 'clean', name: 'Limpieza', amount: 45_000 },
  ],
  expenses: 135_000,
  payroll: 200_000,
  card_fees: 25_000,
  net_profit: 235_000,
});
const kinds: Kinds = new Map([
  ['rent', 'fixed'],
  ['clean', 'variable'],
]);

const rows = statementRows(lines(), before, kinds);
const row = (key: string) => rows.find((r) => r.key === key);

describe('statementRows', () => {
  it('are the income statement, expenses split by the kind of their category', () => {
    expect(rows.map((r) => r.label)).toEqual([
      'Ventas netas',
      'Costo de insumos',
      'Merma',
      'Utilidad bruta',
      'Nómina',
      'Gastos fijos',
      'Gastos variables',
      'Comisiones de tarjeta',
      'Utilidad de operación',
    ]);
  });

  it('effect is the change in profit: income up adds, income down takes away', () => {
    expect(row('net_sales')?.effect).toBe(100_000);
    expect(row('gross_profit')?.effect).toBe(45_000);
    expect(row('net_profit')?.effect).toBe(55_000);
    expect(statementRows(before, lines(), kinds)[0]?.effect).toBe(-100_000);
  });

  it('effect of a cost: rising takes away, saving adds', () => {
    expect(row('cost_of_goods')?.effect).toBe(-50_000);
    expect(row('fixed')?.effect).toBe(-10_000);
    expect(row('payroll')?.effect).toBe(20_000);
    expect(row('variable')?.effect).toBe(-5_000);
    expect(row('card_fees')?.effect).toBe(5_000);
    expect(row('waste_value')?.effect).toBe(-5_000);
  });

  it('the effects of the lines add up to the profit change', () => {
    const own = rows.filter((r) => !r.total).reduce((a, r) => a + r.effect, 0);
    expect(own).toBe(row('net_profit')?.effect);
  });

  it('the lines above each total make it, waste included', () => {
    const v = (key: string) => row(key)?.value ?? NaN;
    const gross = v('net_sales') - v('cost_of_goods') - v('waste_value');
    expect(gross).toBe(v('gross_profit'));
    expect(gross - v('payroll') - v('fixed') - v('variable') - v('card_fees')).toBe(
      v('net_profit'),
    );
  });

  it('fixed + variable are the expenses exactly; a category not found counts as variable', () => {
    expect(row('fixed')?.value).toBe(100_000);
    expect(row('variable')?.value).toBe(50_000);
    expect(row('variable')?.detail.map((d) => d.label)).toEqual(['Limpieza', 'Otro']);
    expect(row('fixed')?.detail.map((d) => [d.label, d.effect])).toEqual([['Renta', -10_000]]);
  });

  it('without the categories there is one Gastos row, not a wrong split', () => {
    const plain = statementRows(lines(), before, null);
    expect(plain.map((r) => r.key)).not.toContain('fixed');
    const all = plain.find((r) => r.key === 'expenses');
    expect([all?.label, all?.value, all?.effect]).toEqual(['Gastos', 150_000, -15_000]);
  });

  it('say the % of sales with one decimal, and none without sales', () => {
    expect(row('net_sales')?.pct).toBe('100.0');
    expect(row('cost_of_goods')?.pct).toBe('35.0');
    expect(statementRows(lines({ net_profit: -123_450 }), before, kinds).at(-1)?.pct).toBe('−12.3');
    expect(statementRows(lines({ net_sales: 0 }), before, kinds)[0]?.pct).toBeNull();
  });

  it('a loss reads as a loss, only on the profit line', () => {
    const lost = statementRows(lines({ net_profit: -1 }), before, kinds);
    expect(lost.filter((r) => r.loss).map((r) => r.key)).toEqual(['net_profit']);
    expect(lost.at(-1)?.label).toBe('Pérdida de operación');
    // the name is this period's: a loss before it does not rename a profit
    expect(statementRows(lines(), lines({ net_profit: -1 }), kinds).at(-1)?.label).toBe(
      'Utilidad de operación',
    );
  });
});

describe('inventory shortage (#1375)', () => {
  const short = lines({ inventory_shortage: 8_000, gross_profit: 632_000, net_profit: 282_000 });
  const found = (rows: ReturnType<typeof statementRows>) =>
    rows.find((r) => r.key === 'inventory_shortage');

  it('has its own line under the waste, and the effects still add up', () => {
    const rows = statementRows(short, before, kinds);
    expect(rows.map((r) => r.label).slice(2, 5)).toEqual([
      'Merma',
      'Faltantes de inventario',
      'Utilidad bruta',
    ]);
    expect(found(rows)).toMatchObject({ value: 8_000, effect: -8_000 });
    const own = rows.filter((r) => !r.total && r.key !== 'net_sales');
    expect(own.reduce((s, r) => s + r.effect, 100_000)).toBe(
      rows.find((r) => r.key === 'net_profit')?.effect,
    );
  });
  it('is hidden when both periods are 0, and stays when only this one is', () => {
    expect(found(statementRows(lines(), before, kinds))).toBeUndefined();
    expect(found(statementRows(lines(), short, kinds))).toMatchObject({ value: 0, effect: 8_000 });
  });
  it('is called a surplus when the counts found more', () => {
    const over = lines({ inventory_shortage: -700 });
    expect(found(statementRows(over, before, kinds))?.label).toBe('Sobrante de inventario');
    expect(found(statementRows(lines(), over, kinds))?.label).toBe('Sobrante de inventario');
  });
  it('counts with the supplies in the break-even and the prime cost', () => {
    expect(breakEven(short, kinds)).toBe(498_221);
    expect(primeCost(short, before)?.pct).toBe(54.8);
  });
});

describe('breakEven', () => {
  it('is payroll and fixed costs over what each peso sold leaves after variable costs', () => {
    // (180,000 + 100,000) / (1 - (350,000 + 10,000 + 50,000 + 20,000) / 1,000,000)
    expect(breakEven(lines(), kinds)).toBe(491_228);
  });
  it('cannot be computed without sales, with a ratio of 0 or less, or without the categories', () => {
    expect(breakEven(lines({ net_sales: 0 }), kinds)).toBeNull();
    expect(breakEven(lines({ cost_of_goods: 920_000 }), kinds)).toBeNull();
    expect(breakEven(lines({ cost_of_goods: 2_000_000 }), kinds)).toBeNull();
    expect(breakEven(lines(), null)).toBeNull();
  });
});

describe('primeCost', () => {
  it('is supplies, waste and payroll over sales, against the previous period', () => {
    expect(primeCost(lines(), before)).toEqual({
      pct: 54,
      previous: 56.1,
      moved: -2.1,
      high: false,
    });
  });
  it('is high only above 65 %', () => {
    expect(primeCost(lines({ cost_of_goods: 460_000 }), before)?.high).toBe(false);
    expect(primeCost(lines({ cost_of_goods: 461_000 }), before)?.high).toBe(true);
  });
  it('is null without sales, and has nothing to compare without previous sales', () => {
    expect(primeCost(lines({ net_sales: 0 }), before)).toBeNull();
    expect(primeCost(lines(), lines({ net_sales: 0 }))?.moved).toBeNull();
  });
});

describe('headers', () => {
  it('name the two columns', () => {
    expect(headers('month', { start: '2026-12-01', end: '2026-12-20' })).toEqual({
      current: 'Este mes',
      previous: 'Mes pasado',
    });
  });
});

describe('primeCost without the previous statement', () => {
  it('still says the period, with nothing to compare', () => {
    expect(primeCost(lines(), null)).toMatchObject({ pct: 54, previous: null, moved: null });
  });
});

describe('card fees by terminal', () => {
  const part = (id: string | null, name: string | null, charged: number, fee: number) => ({
    terminal_id: id,
    name,
    fee_pct: id === null ? '3.5' : '3.4',
    charged,
    fee,
  });
  const opened = (now: Record<string, unknown>, before: Record<string, unknown>) =>
    statementRows(lines(now), lines(before), null).find((r) => r.key === 'card_fees')?.detail;

  it('opens one row per terminal, the largest first, with what it charged and keeps', () => {
    const detail = opened(
      {
        card_fees_by_terminal: [
          part(null, null, 100_000, 4_060),
          part('b', 'Banorte', 7_432_100, 293_100),
        ],
      },
      { card_fees_by_terminal: [part('c', 'Clip', 50_000, 1_972)] },
    );
    expect(detail?.map((d) => [d.label, d.value, d.previous, d.effect, d.note])).toEqual([
      ['Banorte', 293_100, 0, -293_100, ['Cobró $74,321', '3.4% + IVA']],
      ['Sin terminal', 4_060, 0, -4_060, ['Cobró $1,000', '3.5% + IVA']],
      ['Clip', 0, 1_972, 1_972, ['Cobró $0', '3.4% + IVA']],
    ]);
  });

  it('does not open without a named terminal in either period', () => {
    expect(opened({ card_fees_by_terminal: [part(null, null, 100, 4)] }, {})).toEqual([]);
    expect(opened({}, {})).toEqual([]);
  });
});
