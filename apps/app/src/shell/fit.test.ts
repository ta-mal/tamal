import { ROLE_PERMISSIONS } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { destinationsFor } from '../modules/access';
import { fitToSlots, TAB_BAR_SLOTS } from './fit';

describe('fitToSlots', () => {
  it('shows everything when it fits, with no "Más"', () => {
    expect(fitToSlots(['a', 'b'], 4)).toEqual({ shown: ['a', 'b'], overflow: [] });
    expect(fitToSlots(['a', 'b', 'c', 'd'], 4)).toEqual({
      shown: ['a', 'b', 'c', 'd'],
      overflow: [],
    });
  });

  it('gives the last slot to "Más" when it does not, and keeps the order', () => {
    expect(fitToSlots(['a', 'b', 'c', 'd', 'e'], 4)).toEqual({
      shown: ['a', 'b', 'c'],
      overflow: ['d', 'e'],
    });
  });

  it('loses nothing', () => {
    const items = Array.from({ length: 12 }, (_, i) => i);
    for (const slots of [4, TAB_BAR_SLOTS]) {
      const { shown, overflow } = fitToSlots(items, slots);
      expect([...shown, ...overflow]).toEqual(items);
      expect(shown.length + (overflow.length > 0 ? 1 : 0)).toBeLessThanOrEqual(slots);
    }
  });
});

describe('the bars of each role', () => {
  const keys = (role: keyof typeof ROLE_PERMISSIONS, slots: number) => {
    const { shown, overflow } = fitToSlots(destinationsFor(ROLE_PERMISSIONS[role]), slots);
    return { shown: shown.map((d) => d.key), more: overflow.length };
  };

  it('a waiter and a cashier have a bar with no "Más"', () => {
    expect(keys('waiter', TAB_BAR_SLOTS)).toEqual({
      shown: ['pos.floor', 'pos.mine', 'kitchen.screen'],
      more: 0,
    });
    expect(keys('cashier', TAB_BAR_SLOTS)).toEqual({
      shown: ['pos.floor', 'pos.cash', 'pos.mine', 'kitchen.screen'],
      more: 0,
    });
  });

  it('an owner on a phone keeps the POS at hand and finds the rest behind "Más"', () => {
    expect(keys('owner', TAB_BAR_SLOTS)).toEqual({
      shown: ['pos.floor', 'pos.cash', 'pos.mine', 'reports'],
      more: 11,
    });
  });

  it('support fits whole in the bar, with no "Más"', () => {
    expect(keys('support', TAB_BAR_SLOTS).more).toBe(0);
  });
});
