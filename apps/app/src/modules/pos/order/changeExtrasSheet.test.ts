import type { MenuItem, ModifierGroup, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { changeOptions, extrasDelta, sameOptions } from './changeExtrasSheet';
import { less, optionsOf, rulesOf, selectionOf, toggle } from './modifiers';

/**
 * #1831 with #1905: "Cambiar extras" on a sent combo whose "elige 2" can take an option twice.
 * The sheet's count ("2 Pastor", "−") is a change, goes to the store and moves the bill.
 */

const group = (id: string, min: number, max: number, names: [string, number][]) =>
  ({
    id,
    name: id,
    min_select: min,
    max_select: max,
    options: names.map(([name, delta], n) => ({
      id: `${id}-${name}`,
      name,
      price_delta: delta,
      sort_order: n,
    })),
  }) as unknown as ModifierGroup;

const groups = {
  tacos: group('tacos', 2, 2, [
    ['Pastor', 500],
    ['Bistec', 0],
  ]),
  salsa: group('salsa', 0, 1, [['Roja', 0]]),
  extras: group('extras', 0, 3, [
    ['Queso', 1500],
    ['Aguacate', 2000],
  ]),
};
const combo = {
  id: 'paquete',
  name: 'Paquete',
  category_id: 'c',
  price: 9900,
  modifier_group_ids: ['tacos', 'salsa', 'extras'],
} as unknown as MenuItem;
const rules = rulesOf(combo, groups);
const tacos = rules.find((r) => r.group.id === 'tacos');
if (tacos === undefined) throw new Error('no tacos group');

const mod = (groupId: string, name: string, price: number, qty?: number) => ({
  group_id: groupId,
  option_id: `${groupId}-${name}`,
  name,
  price_delta: price,
  ...(qty === undefined ? {} : { qty }),
});

const line = (modifiers: ReturnType<typeof mod>[], qty = '1') =>
  ({ id: 'l1', menu_item_id: 'paquete', name: 'Paquete', qty, modifiers }) as unknown as OrderLine;

describe('Cambiar extras counts an option taken twice (#1831, #1905)', () => {
  const sent = line([mod('tacos', 'Pastor', 500), mod('tacos', 'Bistec', 0)]);
  const opened = selectionOf(sent, rules);

  it('a second Pastor in place of Bistec is a change, sent with its count and charged', () => {
    const next = toggle(less(opened, tacos, 'tacos-Bistec'), tacos, 'tacos-Pastor');
    const taken = optionsOf(rules, next);
    expect(sameOptions(optionsOf(rules, opened), taken)).toBe(false);
    expect(changeOptions(sent, rules, taken)).toEqual([{ optionId: 'tacos-Pastor', qty: 2 }]);
    expect(extrasDelta(sent, rules, taken)).toBe(500);
  });

  it('"−" on a Pastor taken twice is a change that lowers the bill, at the price it was sold', () => {
    const twice = line([mod('tacos', 'Pastor', 400, 2)], '3');
    const at = selectionOf(twice, rules);
    const next = toggle(less(at, tacos, 'tacos-Pastor'), tacos, 'tacos-Bistec');
    const taken = optionsOf(rules, next);
    expect(sameOptions(optionsOf(rules, at), taken)).toBe(false);
    expect(changeOptions(twice, rules, taken)).toEqual([
      { optionId: 'tacos-Pastor' },
      { optionId: 'tacos-Bistec' },
    ]);
    expect(extrasDelta(twice, rules, taken)).toBe(-1200);
  });

  it('an untouched count stays as the dish had it, even one the sheet cannot show', () => {
    // A group of one shows a salsa taken twice once.
    const many = line([mod('salsa', 'Roja', 300, 2)]);
    const at = selectionOf(many, rules);
    const extras = rules.find((r) => r.group.id === 'extras');
    if (extras === undefined) throw new Error('no extras group');
    const next = toggle(at, extras, 'extras-Aguacate');
    const taken = optionsOf(rules, next);
    expect(changeOptions(many, rules, taken)).toEqual([
      { optionId: 'salsa-Roja', qty: 2 },
      { optionId: 'extras-Aguacate' },
    ]);
    expect(extrasDelta(many, rules, taken)).toBe(2000);
  });

  it('the same options in another order are no change', () => {
    expect(
      sameOptions(
        [{ optionId: 'a' }, { optionId: 'b', qty: 2 }],
        [{ optionId: 'b', qty: 2 }, { optionId: 'a' }],
      ),
    ).toBe(true);
    expect(sameOptions([{ optionId: 'b', qty: 2 }], [{ optionId: 'b' }])).toBe(false);
  });
});
