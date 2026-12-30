import { type Centavos, decimal, type SalesReport, type SalesRow } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { TOP_DISHES, dishesView } from './dishesView';
import { TODAY_ES as T } from './todayStrings';

const c = (n: number) => n as Centavos;

const dish = (key: string, label: string, units: string, net: number): SalesRow => ({
  key,
  label,
  units: decimal(units),
  net_sales: c(net),
  discounts: c(0),
  voids_count: 0,
  voids_amount: c(0),
});

const byItem = (rows: SalesRow[], net: number, refunds: number | null): SalesReport => ({
  location_id: 'loc',
  start: '2026-12-27',
  end: '2026-12-27',
  group_by: 'item',
  rows,
  total: {
    ...dish('total', 'Total', '0', net),
    units: null,
    dish_refunds: refunds === null ? null : c(refunds),
  },
});

describe('#1859 Lo más vendido hoy', () => {
  it('shows the server’s first 5 dishes in its order, and the rest behind one tap', () => {
    const rows = [
      dish('a', 'Gringa de pastor', '12', 102000),
      dish('b', 'Cerveza', '9', 40500),
      dish('c', 'Taco de suadero', '9', 22500),
      dish('d', 'Agua de horchata', '4', 14000),
      dish('e', 'Quesadilla', '2', 9600),
      dish('f', 'Flan', '1', 4500),
      dish('g', 'Barbacoa', '0.75', 30000),
    ];
    const view = dishesView(byItem(rows, 223100, 0));
    expect(TOP_DISHES).toBe(5);
    expect(view.top.map((d) => d.name)).toEqual([
      'Gringa de pastor',
      'Cerveza',
      'Taco de suadero',
      'Agua de horchata',
      'Quesadilla',
    ]);
    expect(view.all).toHaveLength(7);
    expect(view.more).toBe(2);
    expect(view.top.map((d) => [d.units, d.amount])).toContainEqual(['12 vendidos', 102000]);
    expect(view.all.map((d) => d.units)).toContain('1 vendido');
    expect(view.all.map((d) => d.units)).toContain('0.75 kg');
    expect(view.sum).toBe(223100);
    expect(view.refunds).toBe(0);
    expect(T.seeAll(7)).toBe('Ver todos (7)');
  });

  it('says what refunds took out, so the dishes add up to “Vendido”', () => {
    const view = dishesView(byItem([dish('a', 'Coca-Cola', '1', 3000)], 6000, 3000));
    expect([view.sum, view.refunds, view.more]).toEqual([3000, 3000, 0]);
    expect(T.dishesSum('$30.00')).toBe('Suma de los platillos: $30.00');
    expect(T.refundsOut('$30.00')).toBe('No incluye $30.00 de platillos devueltos.');
  });

  it('keeps only today’s remaining unit when a dish from yesterday was also returned', () => {
    const view = dishesView(byItem([dish('a', 'Agua', '1', 3000)], 6000, 3000));
    expect(view.top).toEqual([{ id: 'a', name: 'Agua', units: '1 vendido', amount: 3000 }]);
    expect([view.sum, view.refunds]).toEqual([3000, 3000]);
  });

  it('reads an empty day, and an older server with no refunds field, as nothing', () => {
    const view = dishesView(byItem([], 0, null));
    expect([view.top, view.all, view.more, view.sum, view.refunds]).toEqual([[], [], 0, 0, 0]);
    expect(T.noDishes).toBe('Todavía no se vende nada hoy.');
    expect(T.topTitle).toBe('Lo más vendido hoy');
  });
});
