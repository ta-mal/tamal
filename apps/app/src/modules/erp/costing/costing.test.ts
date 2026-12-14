import { describe, expect, it } from 'vitest';
import type { CostComponent, DishCost } from '@tamal/api-client';
import {
  type CostSort,
  dateEs,
  fewerZeros,
  filterDishes,
  pesos,
  sortDishes,
  topComponents,
} from './costing';

// The wire types brand centavos and decimals; a test builds plain values and says so once here.
const dish = (name: string, over: Record<string, unknown> = {}): DishCost =>
  ({
    menu_item_id: name,
    name,
    category_id: 'c1',
    price: 10000,
    price_net: 8600,
    cost: 2000,
    food_cost_pct: '23.3',
    margin: 6600,
    target_food_cost_pct: '30',
    over_target: false,
    confidence: 'confirmed',
    ...over,
  }) as unknown as DishCost;

const names = (rows: DishCost[]) => rows.map((r) => r.name);

describe('pesos', () => {
  it('shows centavos as pesos with integer arithmetic', () => {
    expect(pesos(0)).toBe('$0.00');
    expect(pesos(5)).toBe('$0.05');
    expect(pesos(125005)).toBe('$1,250.05');
  });
  it('keeps the sign of a loss in front of the dollar sign', () => {
    expect(pesos(-150)).toBe('-$1.50');
    expect(pesos(-5)).toBe('-$0.05');
  });
});

describe('fewerZeros', () => {
  it('drops the trailing zeros of a decimal string, never rounds', () => {
    expect(fewerZeros('150.000000')).toBe('150');
    expect(fewerZeros('0.250000')).toBe('0.25');
    expect(fewerZeros('12')).toBe('12');
    expect(fewerZeros('0.034500')).toBe('0.0345');
  });
});

describe('dateEs', () => {
  it('writes a date day first, without going through a time zone', () => {
    expect(dateEs('2026-12-04')).toBe('04/12/2026');
    expect(dateEs('nope')).toBe('nope');
  });
});

describe('sortDishes', () => {
  const rows = [
    dish('B', { margin: 500, food_cost_pct: '40.0', price: 3000 }),
    dish('A', { margin: 9000, food_cost_pct: '20.5', price: 9000 }),
    dish('C', { margin: null, cost: null, food_cost_pct: null, confidence: 'missing' }),
    dish('D', { margin: -200, food_cost_pct: '102.3', price: 500 }),
  ];
  const by = (sort: CostSort) => names(sortDishes(rows, sort));

  it('puts the dishes that leave the most first, and the ones with no cost last', () => {
    expect(by('margin-desc')).toEqual(['A', 'B', 'D', 'C']);
  });
  it('puts the ones that leave the least first, still with no cost last', () => {
    expect(by('margin-asc')).toEqual(['D', 'B', 'A', 'C']);
  });
  it('orders by food cost %, highest first, no cost last', () => {
    expect(by('pct-desc')).toEqual(['D', 'B', 'A', 'C']);
    expect(by('pct-asc')).toEqual(['A', 'B', 'D', 'C']);
  });
  it('orders by name and by price, and does not change the list it is given', () => {
    expect(by('name')).toEqual(['A', 'B', 'C', 'D']);
    expect(by('price-desc')).toEqual(['C', 'A', 'B', 'D']);
    expect(names(rows)).toEqual(['B', 'A', 'C', 'D']);
  });
});

describe('filterDishes', () => {
  const rows = [
    dish('Taco al pastor'),
    dish('Té de jamaica', { category_id: 'c2', over_target: true }),
    dish('Platillo del día', { category_id: null, confidence: 'estimated' }),
  ];
  it('finds a name without caring for accents or capitals', () => {
    expect(names(filterDishes(rows, { text: 'TE DE', categoryId: '', onlyOver: false }))).toEqual([
      'Té de jamaica',
    ]);
  });
  it('keeps one category, or only the dishes above the target', () => {
    expect(names(filterDishes(rows, { text: '', categoryId: 'c2', onlyOver: false }))).toEqual([
      'Té de jamaica',
    ]);
    expect(names(filterDishes(rows, { text: '', categoryId: '', onlyOver: true }))).toEqual([
      'Té de jamaica',
    ]);
  });
  it('shows everything when nothing is asked', () => {
    expect(filterDishes(rows, { text: ' ', categoryId: '', onlyOver: false })).toHaveLength(3);
  });
});

describe('topComponents', () => {
  const part = (name: string, share: string | null, cost: number | null) =>
    ({
      ingredient_id: name,
      name,
      qty_base: '1',
      base_unit: 'g',
      cost,
      share_pct: share,
    }) as unknown as CostComponent;
  it('takes the ingredients that weigh most in the cost, at most `n`', () => {
    const rows = [
      part('a', '10.0', 100),
      part('b', '55.5', 555),
      part('c', null, null),
      part('d', '30.0', 300),
    ];
    expect(topComponents(rows, 2).map((r) => r.name)).toEqual(['b', 'd']);
  });
});
