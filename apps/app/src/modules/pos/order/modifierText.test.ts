import type { LineModifier } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { modifierText } from './modifierText';

/**
 * #1905 (review): an option taken twice reads on the order column with what it adds to one dish,
 * "2 × Pastor +$10.00", never "+$5.00" that a waiter would read as the whole of it.
 */

const modifier = (name: string, delta: number, qty?: number) =>
  ({
    group_id: 'g',
    option_id: name,
    name,
    price_delta: delta,
    ...(qty === undefined ? {} : { qty }),
  }) as LineModifier;

describe('an option on the order column', () => {
  it('taken twice with a price: the count and what both add', () => {
    expect(modifierText(modifier('Pastor', 500, 2))).toBe('2 × Pastor +$10.00');
  });

  it('taken once, free, or money off: as before', () => {
    expect(modifierText(modifier('Queso', 1500))).toBe('Queso +$15.00');
    expect(modifierText(modifier('Bistec', 0, 2))).toBe('2 × Bistec');
    expect(modifierText(modifier('Sin carne', -1000, 1))).toBe('Sin carne -$10.00');
  });
});
