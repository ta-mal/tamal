import { describe, expect, it } from 'vitest';
import type { CostComponent, DishCost } from '@tamal/api-client';
import {
  type CostFilter,
  dateEs,
  fewerZeros,
  filterDishes,
  pct1,
  pesos,
  pesosShort,
  segmentCounts,
  shares,
  sortByProfit,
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

describe('pct1', () => {
  it('shows at most one decimal and never trailing zeros', () => {
    expect(pct1('43.1234')).toBe('43.1%');
    expect(pct1('30.000000')).toBe('30%');
    expect(pct1('28.96')).toBe('29%');
    expect(pct1('0.04')).toBe('0%');
    expect(pct1(null)).toBe('—');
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

describe('pesosShort', () => {
  it('drops .00 and never rounds centavos away', () => {
    expect(pesosShort(12500)).toBe('$125');
    expect(pesosShort(4250)).toBe('$42.50');
    expect(pesosShort(123400)).toBe('$1,234');
  });
});

describe('shares', () => {
  const of = (food_cost_pct: string | null) => shares(dish('a', { food_cost_pct }));

  it('shows the cost as the API gives it, to one decimal, and the profit as what is left', () => {
    expect(of('43.1')).toEqual({ cost: '43.1%', profit: '56.9%' });
    expect(of('28.4000')).toEqual({ cost: '28.4%', profit: '71.6%' });
    expect(of('30')).toEqual({ cost: '30%', profit: '70%' });
    expect(of('0')).toEqual({ cost: '0%', profit: '100%' });
  });
  it('adds up to 100 as shown, whatever was rounded', () => {
    // each rounded on its own would say 33.4 and 66.7
    expect(of('33.3500')).toEqual({ cost: '33.4%', profit: '66.6%' });
    expect(of('99.9600')).toEqual({ cost: '100%', profit: '0%' });
  });
  it('is below zero when the dish costs more than its price', () => {
    expect(of('120.4500')).toEqual({ cost: '120.5%', profit: '-20.5%' });
  });
  it('says nothing for a dish with no percentage', () => {
    expect(of(null)).toBeNull();
  });
});

describe('sortByProfit', () => {
  const rows = [
    dish('B', { margin: 3000 }),
    dish('Sin', { cost: null, margin: null }),
    dish('Pierde', { margin: -500 }),
    dish('A', { margin: 3000 }),
    dish('C', { margin: 9000 }),
  ];
  it('puts what leaves the most pesos first, a loss after, and no cost last', () => {
    expect(names(sortByProfit(rows))).toEqual(['C', 'A', 'B', 'Pierde', 'Sin']);
  });
  it('does not change the list it is given', () => {
    sortByProfit(rows);
    expect(names(rows)[0]).toBe('B');
  });
});

describe('filterDishes and segmentCounts', () => {
  const none = { cost: null, food_cost_pct: null, margin: null, confidence: 'missing' };
  const rows = [
    dish('Taco al pastor'),
    dish('Té de jamaica', { category_id: 'c2' }),
    dish('Platillo del día', { category_id: null, ...none }),
    dish('Sin precio de insumo', none),
  ];
  const recipes = new Set(['Taco al pastor', 'Té de jamaica', 'Sin precio de insumo']);
  const f = (over: Partial<CostFilter>) =>
    names(filterDishes(rows, recipes, { text: '', categoryId: '', segment: 'all', ...over }));
  it('finds a name without caring for accents or capitals', () => {
    expect(f({ text: 'TE DE' })).toEqual(['Té de jamaica']);
  });
  it('keeps one category', () => {
    expect(f({ categoryId: 'c2' })).toEqual(['Té de jamaica']);
  });
  it('a recipe with an unpriced ingredient is not "Sin receta"', () => {
    expect(f({ segment: 'norecipe' })).toEqual(['Platillo del día']);
    expect(segmentCounts(rows, recipes)).toEqual({ all: 4, norecipe: 1 });
  });
  it('shows everything when nothing is asked', () => {
    expect(f({ text: ' ' })).toHaveLength(4);
  });
});
