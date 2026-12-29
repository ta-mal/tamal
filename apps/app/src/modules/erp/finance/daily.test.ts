import type { StatementLines } from '@tamal/api-client';
import { describe, expect, test } from 'vitest';
import { digestText, lastDay, longDay, soldParts, type Told, waterfall, weekOf } from './daily';

const lines = (over: Partial<Record<keyof StatementLines, number>> = {}) =>
  ({
    net_sales: 2_486_000,
    cost_of_goods: 800_000,
    waste_value: 64_000,
    inventory_shortage: 0,
    gross_profit: 1_622_000,
    payroll: 600_000,
    expenses: 250_000,
    card_fees: 45_000,
    net_profit: 727_000,
    net_margin_pct: null,
    expenses_by_category: [],
    card_fees_by_terminal: [],
    tips: 0,
    discounts: 0,
    ...over,
  }) as unknown as StatementLines;
const day = (start: string, net_sales: number) => ({ start, lines: lines({ net_sales }) });
const told = (over: Parameters<typeof lines>[0] = {}, before = 2_310_000): Told => ({
  date: '2026-12-19',
  lines: lines(over),
  tickets: 71,
  before,
});

describe('the day told', () => {
  test('is the last one that sold before today', () => {
    const days = [day('2026-12-18', 5), day('2026-12-19', 7), day('2026-12-20', 0)];
    expect(lastDay([...days, day('2026-12-21', 9)], '2026-12-21')).toBe('2026-12-19');
    expect(lastDay([day('2026-12-20', 0)], '2026-12-21')).toBeNull();
  });
  test('says its date and its seven days, one without a figure as no sales', () => {
    expect(longDay('2026-12-19')).toBe('sábado 19 de diciembre');
    const week = weekOf([day('2026-12-19', 7), day('2026-12-13', 3)], '2026-12-19');
    expect(week.map((w) => w.sales)).toEqual([3, 0, 0, 0, 0, 0, 7]);
  });
});

describe('from the sales to what was left', () => {
  test('each piece starts where the one before it ends', () => {
    const [sales, supplies, costs, rest] = waterfall(lines());
    expect(sales).toMatchObject({ from: 0, width: 100 });
    expect(costs?.from).toBeCloseTo(supplies?.width ?? 0);
    expect((rest?.from ?? 0) + (rest?.width ?? 0)).toBeCloseTo(100);
    expect(rest?.centavos).toBe(727_000);
  });
  test('a loss is what goes past the sales', () => {
    const [sales, , , rest] = waterfall(lines({ net_sales: 1_000_000, net_profit: -759_000 }));
    expect(sales?.width).toBeLessThan(100);
    expect(rest?.from).toBeCloseTo(sales?.width ?? 0);
    expect((rest?.from ?? 0) + (rest?.width ?? 0)).toBeCloseTo(100);
  });
  test('a count that found more than expected never draws a bar backwards', () => {
    const pieces = waterfall(lines({ cost_of_goods: 0, waste_value: 0, inventory_shortage: -90 }));
    for (const p of pieces) expect(Math.min(p.from, p.width)).toBeGreaterThanOrEqual(0);
  });
});

describe('the words', () => {
  test('the change is said against the same weekday, and not without one', () => {
    const say = (before: number) => soldParts(told({}, before)).join('');
    expect(say(2_310_000)).toBe('Vendiste $24,860 en 71 cuentas, 8% más que el sábado pasado.');
    expect(say(4_440_000)).toContain('44% menos que el sábado pasado');
    expect(say(2_480_000)).toContain('igual que el sábado pasado');
    expect(say(0)).toBe('Vendiste $24,860 en 71 cuentas.');
  });
  test('the message has the same figures, and a loss its own words', () => {
    const won = digestText('El Güero', told(), [], 2, 1);
    expect(won).toBe(
      [
        'El Güero, sábado 19 de diciembre',
        '',
        'Utilidad de operación: $7,270 (29.2% de tus ventas).',
        'Vendiste $24,860 en 71 cuentas, 8% más que el sábado pasado.',
        'Quitando insumos y merma te quedaron $16,220, un margen de 65.2%.',
        'La nómina, los gastos y las comisiones del día fueron $8,950.',
        '',
        '2 cuentas en revisión no suman ventas ni costos.',
        '1 alerta pendiente.',
      ].join('\n'),
    );
    const places = [{ id: 'p', name: 'Polanco', sales: 942_000, profit: -44_000 }];
    const lost = digestText('El Güero', told({ net_profit: -50_000 }), places, 0, 0);
    expect(lost).toContain('Pérdida de operación: $500');
    expect(lost).toContain('No alcanzó');
    expect(lost.endsWith('Polanco: vendió $9,420, con pérdida de $440.')).toBe(true);
  });
});
