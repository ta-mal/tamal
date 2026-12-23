import { describe, expect, it } from 'vitest';
import type { ItemPerformance } from '@tamal/api-client';
import { isLowMargin, unitsText, worstOnly } from './dishes';

// The wire types brand centavos and decimals; a test builds plain values and says so once here.
const dish = (over: Record<string, unknown> = {}): ItemPerformance =>
  ({
    menu_item_id: 'id',
    name: 'Taco',
    units: '10',
    net_sales: 100000,
    margin: 70000,
    food_cost_pct: '30.0000',
    ...over,
  }) as unknown as ItemPerformance;

describe('unitsText', () => {
  it('drops empty decimals and keeps one', () => {
    expect(unitsText('613.000000')).toBe('613');
    expect(unitsText('4.478616')).toBe('4.5');
    expect(unitsText('1250')).toBe('1,250');
  });
});

describe('isLowMargin', () => {
  it('is a food cost above 40%, and never for a dish with no recipe', () => {
    expect(isLowMargin(dish({ food_cost_pct: '40.0000' }))).toBe(false);
    expect(isLowMargin(dish({ food_cost_pct: '40.1000' }))).toBe(true);
    expect(isLowMargin(dish({ margin: null, food_cost_pct: null }))).toBe(false);
  });
});

describe('worstOnly', () => {
  it('leaves out the dishes that are already the stars', () => {
    const a = dish({ menu_item_id: 'a' });
    const b = dish({ menu_item_id: 'b' });
    const c = dish({ menu_item_id: 'c' });
    expect(worstOnly([a, b], [b, c])).toEqual([c]);
    expect(worstOnly([a], [])).toEqual([]);
  });
});
