import type { MenuItem } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { topSellerItems } from './menu';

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

  it('keeps a sold-out dish (it shows greyed) and lists a dish once', () => {
    expect(topSellerItems(['d2', 'd2', 'd1'], menu, 12).map((d) => d.id)).toEqual(['d2', 'd1']);
  });

  it('is empty with no history, so the screen has no tab', () => {
    expect(topSellerItems([], menu, 12)).toEqual([]);
  });
});
