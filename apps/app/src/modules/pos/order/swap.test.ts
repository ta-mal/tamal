import type { MenuItem, ModifierGroup, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { rulesOf } from './modifiers';
import { swapOptions } from './swap';

const group = (id: string, min: number, max: number, options: string[]): ModifierGroup =>
  ({
    id,
    name: id,
    min_select: min,
    max_select: max,
    options: options.map((o) => ({ id: o, name: o, price_delta: 0 })),
  }) as unknown as ModifierGroup;

const dish = (groups: string[], extra: Partial<MenuItem> = {}): MenuItem =>
  ({ id: 'd', name: 'Dish', modifier_group_ids: groups, ...extra }) as unknown as MenuItem;

const lineWith = (...optionIds: string[]): OrderLine =>
  ({
    modifiers: optionIds.map((option_id) => ({
      group_id: 'g',
      option_id,
      name: option_id,
      qty: 1,
    })),
  }) as unknown as OrderLine;

const rulesFor = (item: MenuItem, groups: ModifierGroup[]) =>
  rulesOf(item, Object.fromEntries(groups.map((g) => [g.id, g])));

describe('swapOptions (#1623): what a sold-out line carries to the dish that replaces it', () => {
  it('keeps the options the new dish also offers', () => {
    const groups = [group('g', 0, 2, ['sin-cebolla', 'extra-queso'])];
    const item = dish(['g']);
    expect(swapOptions(lineWith('extra-queso'), item, rulesFor(item, groups))).toEqual([
      { optionId: 'extra-queso', qty: 1 },
    ]);
  });

  it('drops the options the new dish does not offer', () => {
    const item = dish([]);
    expect(swapOptions(lineWith('extra-queso'), item, [])).toEqual([]);
  });

  it('asks the dish sheet when a required group is left empty', () => {
    const groups = [group('size', 1, 1, ['chico', 'grande'])];
    const item = dish(['size']);
    expect(swapOptions(lineWith(), item, rulesFor(item, groups))).toBeNull();
  });

  it('asks the dish sheet for a dish sold by weight or at an open price', () => {
    expect(swapOptions(lineWith(), dish([], { sold_by_weight: true }), [])).toBeNull();
    expect(swapOptions(lineWith(), dish([], { open_price: true }), [])).toBeNull();
  });
});
