import { describe, expect, it } from 'vitest';
import type { CostComponent, DishCost } from '@tamal/api-client';
import {
  type CostFilter,
  costToTarget,
  dateEs,
  fewerZeros,
  filterDishes,
  marginAgainstGoal,
  reachCount,
  pct1,
  pesos,
  pesosRound,
  segmentCounts,
  sortByUrgency,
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

describe('pesosRound', () => {
  it('shows whole pesos, with no .00', () => {
    expect(pesosRound(12500)).toBe('$125');
    expect(pesosRound(4249)).toBe('$42');
    expect(pesosRound(123456)).toBe('$1,235');
    expect(pesosRound(-300)).toBe('-$3');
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

describe('sortByUrgency', () => {
  const rows = [
    dish('B', { food_cost_pct: '33.0' }),
    dish('A', { food_cost_pct: '28.0' }),
    dish('C', { cost: null, food_cost_pct: null, confidence: 'missing' }),
    dish('D', { food_cost_pct: '43.1', over_target: true }),
    dish('E', { food_cost_pct: '49.1', target_food_cost_pct: '40', over_target: true }),
  ];
  it('puts the dishes furthest over their OWN target first, and the ones with no cost last', () => {
    expect(names(sortByUrgency(rows))).toEqual(['D', 'E', 'B', 'A', 'C']);
  });
  it('does not change the list it is given', () => {
    sortByUrgency(rows);
    expect(names(rows)).toEqual(['B', 'A', 'C', 'D', 'E']);
  });
});

describe('filterDishes', () => {
  const rows = [
    dish('Taco al pastor'),
    dish('Té de jamaica', { category_id: 'c2', over_target: true }),
    dish('Platillo del día', {
      category_id: null,
      cost: null,
      food_cost_pct: null,
      confidence: 'missing',
    }),
  ];
  const f = (over: Partial<CostFilter>) =>
    names(filterDishes(rows, { text: '', categoryId: '', segment: 'all', ...over }));
  it('finds a name without caring for accents or capitals', () => {
    expect(f({ text: 'TE DE' })).toEqual(['Té de jamaica']);
  });
  it('keeps one category', () => {
    expect(f({ categoryId: 'c2' })).toEqual(['Té de jamaica']);
  });
  it('keeps only the dishes over their target, or only the ones with no recipe', () => {
    expect(f({ segment: 'over' })).toEqual(['Té de jamaica']);
    expect(f({ segment: 'norecipe' })).toEqual(['Platillo del día']);
  });
  it('shows everything when nothing is asked', () => {
    expect(f({ text: ' ' })).toHaveLength(3);
  });
});

describe('segmentCounts', () => {
  it('counts all, over target and no recipe', () => {
    const rows = [
      dish('a', { over_target: true }),
      dish('b', { over_target: true }),
      dish('c'),
      dish('d', { cost: null, food_cost_pct: null, confidence: 'missing' }),
    ];
    expect(segmentCounts(rows)).toEqual({ all: 4, over: 2, norecipe: 1 });
  });
});

describe('costToTarget', () => {
  it('is the target share of the price without IVA, in centavos', () => {
    expect(costToTarget(dish('a', { price_net: 7328, target_food_cost_pct: '30' }))).toBe(2198);
    expect(costToTarget(dish('a', { price_net: 8600, target_food_cost_pct: '34.1' }))).toBe(2933);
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

describe('marginAgainstGoal', () => {
  const of = (food_cost_pct: string | null, target: string, over_target: boolean) =>
    marginAgainstGoal(dish('a', { food_cost_pct, target_food_cost_pct: target, over_target }));

  it('turns the cost percents into margin and goal, with one decimal and no float noise', () => {
    expect(of('10.4', '20', false)).toEqual({ margin: '89.6%', goal: '80%' });
    expect(of('54.1', '20', true)).toEqual({ margin: '45.9%', goal: '80%' });
    expect(of('32.8', '30', true)).toEqual({ margin: '67.2%', goal: '70%' });
    expect(of('28.400000', '37.500000', false)).toEqual({ margin: '71.6%', goal: '62.5%' });
  });
  it('keeps a dish exactly on its goal at the goal', () => {
    expect(of('30.0', '30', false)).toEqual({ margin: '70.0%', goal: '70%' });
  });
  it('never shows a dish over its target as having reached the goal', () => {
    // 69.96 rounds to 70.0, the goal; the API says it is below.
    expect(of('30.04', '30', true)).toEqual({ margin: '69.9%', goal: '70%' });
    // the API compared more decimals than it sent
    expect(of('30.0', '30', true)).toEqual({ margin: '69.9%', goal: '70%' });
    expect(of('29.98', '29.97', true)).toEqual({ margin: '69.9%', goal: '70%' });
  });
  it('never shows a dish within its target as below the goal', () => {
    expect(of('30.1', '30', false)).toEqual({ margin: '70.0%', goal: '70%' });
  });
  it('gives no figure for a dish with no cost', () => {
    expect(of(null, '30', false)).toEqual({ margin: null, goal: '70%' });
  });
});

describe('reachCount', () => {
  it('counts the dishes that reach their goal among the ones with a cost', () => {
    const rows = [
      dish('a'),
      dish('b', { over_target: true }),
      dish('c', { cost: null, food_cost_pct: null, confidence: 'missing' }),
    ];
    expect(reachCount(rows)).toEqual({ reach: 1, total: 2 });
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
