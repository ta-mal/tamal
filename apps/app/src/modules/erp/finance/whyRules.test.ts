import { describe, expect, it } from 'vitest';
import type { StatementLines } from '@tamal/api-client';
import { biggestExpenseChanges, primeCost, whyChanged } from './whyRules';

const cat = (category_id: string, name: string, amount: number) => ({ category_id, name, amount });
const lines = (l: Record<string, unknown>): StatementLines =>
  ({
    net_sales: 0,
    cost_of_goods: 0,
    gross_profit: 0,
    expenses: 0,
    expenses_by_category: [],
    payroll: 0,
    card_fees: 0,
    net_profit: 0,
    ...l,
  }) as unknown as StatementLines;

// the demo month: Centro, December against November (centavos)
const now = lines({
  net_sales: 43_846_767,
  cost_of_goods: 13_571_724,
  payroll: 8_507_143,
  card_fees: 1_288_183,
  expenses: 2_849_870,
  net_profit: 17_629_847,
  expenses_by_category: [
    cat('r', 'Renta', 1_935_480),
    cat('g', 'Gas', 317_050),
    cat('m', 'Mantenimiento', 95_000),
    cat('v', 'Insumos varios', 83_000),
  ],
});
const before = lines({
  net_sales: 38_006_074,
  cost_of_goods: 12_174_252,
  payroll: 7_917_855,
  card_fees: 1_164_909,
  expenses: 2_858_320,
  net_profit: 13_890_738,
  expenses_by_category: [
    cat('r', 'Renta', 2_000_000),
    cat('g', 'Gas', 185_000),
    cat('m', 'Mantenimiento', 240_000),
  ],
});

describe('whyChanged', () => {
  const why = whyChanged(now, before, 'el mes pasado');

  it('asks why the profit grew, with the difference in whole pesos', () => {
    expect(why.title).toBe('¿Por qué ganaste $37,391 más?');
    expect(why.total).toBe(17_629_847 - 13_890_738);
  });

  it('gives each line a title and a note from its own numbers', () => {
    expect(why.rows.map((r) => [r.key, r.title, r.note])).toEqual([
      ['net_sales', 'Vendiste más', 'Las ventas subieron 15%.'],
      ['cost_of_goods', 'Gastaste más en insumos', 'De cada $100: de $32 a $31.'],
      ['payroll', 'Pagaste más nómina', 'De cada $100: de $21 a $19.'],
      ['card_fees', 'Más comisiones de tarjeta', 'Se mueven con lo que cobras con tarjeta.'],
      ['expenses', 'Gastos casi iguales', 'Subió: Gas. Bajó: Mantenimiento.'],
    ]);
  });

  it('signs each effect on the profit: sales add, costs take away', () => {
    const effect = Object.fromEntries(why.rows.map((r) => [r.key, r.effect]));
    expect(effect.net_sales).toBe(5_840_693);
    expect(effect.cost_of_goods).toBe(-1_397_472);
    expect(effect.expenses).toBe(8_450);
  });

  it('says "menos" and the loss words when they apply', () => {
    expect(whyChanged(before, now, 'el mes pasado').title).toBe('¿Por qué ganaste $37,391 menos?');
    const lost = whyChanged(
      lines({ net_sales: 100_000, net_profit: -50_000 }),
      lines({ net_sales: 100_000, net_profit: -20_000 }),
      'el mes pasado',
    );
    expect(lost.title).toBe('¿Por qué perdiste $300 más?');
    expect(whyChanged(now, now, 'el mes pasado').title).toBe('¿Qué cambió contra el mes pasado?');
  });

  it('reads a small change as "casi igual" and a line that went down as such', () => {
    const r = whyChanged(
      lines({ net_sales: 1_000_000, payroll: 100_000 }),
      lines({ net_sales: 1_010_000, payroll: 300_000 }),
      'el mes pasado',
    ).rows;
    expect(r[0]?.title).toBe('Vendiste casi lo mismo');
    expect(r[2]?.title).toBe('Pagaste menos nómina');
  });
});

describe('primeCost', () => {
  it('is insumos plus nómina over sales, with its band', () => {
    expect(primeCost(now, before)).toEqual({ pct: 50.4, previous: 52.9, band: 'good' });
    expect(primeCost(lines({ net_sales: 100, cost_of_goods: 40, payroll: 22 }), null)?.band).toBe(
      'watch',
    );
    expect(primeCost(lines({ net_sales: 100, cost_of_goods: 50, payroll: 16 }), null)?.band).toBe(
      'high',
    );
    expect(primeCost(lines({}), null)).toBeNull();
  });
});

describe('biggestExpenseChanges', () => {
  it('lists the three categories that moved most, a new one as such', () => {
    expect(biggestExpenseChanges(now, before).map((c) => [c.name, c.diff, c.pct])).toEqual([
      ['Mantenimiento', -145_000, -60],
      ['Gas', 132_050, 71],
      ['Insumos varios', 83_000, null],
    ]);
  });
});
