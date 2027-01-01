import type { MenuItem } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { isAvailable, topSellerItems } from './menu';

const dish = (n: number, more: Partial<MenuItem> = {}) =>
  ({ id: `d${String(n)}`, name: `Plato ${String(n)}`, price: 1000, ...more }) as MenuItem;

describe('the dishes of "Lo más pedido"', () => {
  const menu = [dish(1), dish(2, { is_available: false }), dish(3), dish(4)];

  it('keeps the ranked order and at most the limit', () => {
    expect(topSellerItems(['d3', 'd1', 'd4'], menu, 2).map((d) => d.id)).toEqual(['d3', 'd1']);
  });

  it('skips a dish that left the menu and lets the next one take its place', () => {
    expect(topSellerItems(['gone', 'd3', 'd1'], menu, 2).map((d) => d.id)).toEqual(['d3', 'd1']);
  });

  it('keeps a sold-out dish (it shows greyed) after the ones that can be sold, and lists a dish once', () => {
    expect(topSellerItems(['d2', 'd2', 'd1'], menu, 12).map((d) => d.id)).toEqual(['d1', 'd2']);
  });

  it('sorts sold-out dishes last, each group in ranked order, before cutting at the limit (TM-2248)', () => {
    const big = [
      dish(1, { is_available: false }),
      dish(2),
      dish(3, { is_active: false }),
      dish(4),
      dish(5),
    ];
    expect(topSellerItems(['d1', 'd2', 'd3', 'd4', 'd5'], big, 3).map((d) => d.id)).toEqual([
      'd2',
      'd4',
      'd5',
    ]);
  });

  it('counts only the dishes that can be sold for the badge (TM-2248)', () => {
    const shown = topSellerItems(['d2', 'd1', 'd3'], menu, 12);
    expect(shown.filter(isAvailable)).toHaveLength(2);
  });

  it('is empty with no history, so the screen has no tab', () => {
    expect(topSellerItems([], menu, 12)).toEqual([]);
  });
});
