import { ROLE_PERMISSIONS, ROLES } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { accountDestinations, type Destination, destinationsFor, posOnly } from '../modules/access';
import { fitToSlots, sideOf, TAB_BAR_SLOTS } from './fit';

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

/** What the rail, the phone's bar and "Más" hold (TM-2054); `pos` is the side on screen. */
describe('the two sides of each role', () => {
  const keys = (places: readonly Destination[]) => places.map((d) => d.key);
  const side = (places: Destination[], pos: boolean) => {
    const { rail, bar, railMore, barMore, across } = sideOf(places, pos);
    return {
      rail: keys(rail),
      bar: keys(bar),
      railMore: keys(railMore),
      barMore: keys(barMore),
      across: across?.key,
    };
  };
  const SETUP = ['alerts', 'floor', 'stations', 'devices', 'printers.list'];

  it('an owner: the office, with the point of sale one tap away', () => {
    expect(side(accountDestinations(ROLE_PERMISSIONS.owner), false)).toEqual({
      rail: ['finance', 'reports', 'inventory', 'costing', 'catalog', 'staff'],
      railMore: [...SETUP, 'settings'],
      bar: ['finance', 'reports', 'inventory', 'costing'],
      barMore: ['catalog', 'staff', ...SETUP, 'settings'],
      across: 'pos.floor',
    });
  });

  it('an owner in the point of sale: its places, and the way back in the bar', () => {
    expect(side(accountDestinations(ROLE_PERMISSIONS.owner), true)).toEqual({
      rail: ['pos.floor', 'pos.cash', 'pos.mine', 'today.screen', 'kitchen.screen'],
      railMore: [],
      bar: ['pos.floor', 'pos.cash', 'pos.mine'],
      barMore: ['today.screen', 'kitchen.screen'],
      across: 'finance',
    });
  });

  it('a waiter and a cashier have only the point of sale, with no "Más"', () => {
    for (const [role, places] of [
      ['waiter', ['pos.floor', 'pos.mine', 'kitchen.screen']],
      ['cashier', ['pos.floor', 'pos.cash', 'pos.mine', 'kitchen.screen']],
    ] as const) {
      expect(side(destinationsFor(ROLE_PERMISSIONS[role]), true), role).toEqual({
        rail: places,
        railMore: [],
        bar: places,
        barMore: [],
        across: undefined,
      });
    }
  });

  it('a tablet keeps its printers in the point of sale, with no network too', () => {
    const { rail, across } = side(destinationsFor(posOnly(ROLE_PERMISSIONS.manager)), true);
    expect(rail).toContain('printers.list');
    expect(across).toBeUndefined();
  });

  it('nobody loses a place: each one is on one side, in the rail and in the bar', () => {
    for (const role of ROLES) {
      const all = accountDestinations(ROLE_PERMISSIONS[role]);
      const [office, pos] = [sideOf(all, false), sideOf(all, true)];
      const rail = [office, pos].flatMap((s) => [...s.rail, ...s.railMore]);
      const bar = [office, pos].flatMap((s) => [...s.bar, ...s.barMore]);
      expect(keys(rail).sort(), role).toEqual(keys(all).sort());
      expect(keys(bar).sort(), role).toEqual(keys(all).sort());
    }
  });
});
