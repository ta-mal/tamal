import type { MenuItem, ModifierGroup } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import {
  countOf,
  type GroupRule,
  isFull,
  less,
  missing,
  optionsOf,
  repeats,
  rulesOf,
  type Selection,
  selectionOf,
  takenOptions,
  toggle,
} from './modifiers';

/**
 * #1905 (waiter loop r70): in a group that takes more than one ("elige 2"), the same option may
 * be taken more than once, up to the group's max: "dos de pastor". A second tap on a chosen
 * option takes it again; the "−" beside it takes one off.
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
    ['Suadero', 0],
  ]),
  agua: group('agua', 1, 1, [
    ['Horchata', 0],
    ['Jamaica', 0],
  ]),
  salsa: group('salsa', 0, 1, [['Roja', 0]]),
  extras: group('extras', 0, 3, [
    ['Queso', 1500],
    ['Aguacate', 2000],
  ]),
};
const combo = {
  id: 'paquete',
  name: 'Paquete 2 tacos + agua',
  category_id: 'c',
  price: 9900,
  modifier_group_ids: ['tacos', 'agua', 'salsa', 'extras'],
} as unknown as MenuItem;
const rules = rulesOf(combo, groups);
const rule = (id: string): GroupRule => {
  const found = rules.find((r) => r.group.id === id);
  if (found === undefined) throw new Error(`no rule ${id}`);
  return found;
};
const tacos = rule('tacos');
const none: Selection = {};

describe('an option taken more than once (#1905)', () => {
  it('a second tap on Pastor in "elige 2" takes it twice and fills the group', () => {
    let selection = toggle(none, tacos, 'tacos-Pastor');
    selection = toggle(selection, tacos, 'tacos-Pastor');
    expect(selection).toEqual({ tacos: ['tacos-Pastor', 'tacos-Pastor'] });
    expect(isFull(selection, tacos)).toBe(true);
    expect(missing([tacos], selection)).toEqual([]);
    expect(countOf(selection, tacos, 'tacos-Pastor')).toBe(2);
  });

  it('never goes past the group max: a full group takes no other option', () => {
    let selection = toggle(none, tacos, 'tacos-Pastor');
    selection = toggle(selection, tacos, 'tacos-Pastor');
    expect(toggle(selection, tacos, 'tacos-Bistec')).toBe(selection);
  });

  it('a tap on a chosen option of a full group takes it off whole, as before', () => {
    let selection = toggle(none, tacos, 'tacos-Pastor');
    selection = toggle(selection, tacos, 'tacos-Bistec');
    expect(toggle(selection, tacos, 'tacos-Pastor')).toEqual({ tacos: ['tacos-Bistec'] });
    const twice = toggle(toggle(none, tacos, 'tacos-Pastor'), tacos, 'tacos-Pastor');
    expect(toggle(twice, tacos, 'tacos-Pastor')).toEqual({ tacos: [] });
  });

  it('the "−" takes one off, and nothing when the option is not taken', () => {
    const twice = toggle(toggle(none, tacos, 'tacos-Pastor'), tacos, 'tacos-Pastor');
    const once = less(twice, tacos, 'tacos-Pastor');
    expect(once).toEqual({ tacos: ['tacos-Pastor'] });
    expect(less(once, tacos, 'tacos-Pastor')).toEqual({ tacos: [] });
    expect(less(none, tacos, 'tacos-Bistec')).toBe(none);
  });

  it('a single choice stays a radio and an optional one of 1 still takes off', () => {
    const agua = rule('agua');
    const chosen = toggle(none, agua, 'agua-Horchata');
    expect(toggle(chosen, agua, 'agua-Horchata')).toBe(chosen);
    const salsa = rule('salsa');
    const on = toggle(none, salsa, 'salsa-Roja');
    expect(toggle(on, salsa, 'salsa-Roja')).toEqual({ salsa: [] });
  });

  it('an optional group of several ("hasta 3", the extras) still takes a chosen one off', () => {
    const extras = rule('extras');
    expect(repeats(extras)).toBe(false);
    expect(repeats(tacos)).toBe(true);
    const on = toggle(none, extras, 'extras-Queso');
    expect(toggle(on, extras, 'extras-Queso')).toEqual({ extras: [] });
    const line = {
      modifiers: [{ group_id: 'extras', option_id: 'extras-Queso', name: 'Queso', qty: 2 }],
    };
    // A line that already has it twice (another device) keeps it twice when it is changed.
    expect(selectionOf(line, rules)).toEqual({ extras: ['extras-Queso', 'extras-Queso'] });
  });

  it('hands the write layer each option once with how many times, in the menu order', () => {
    const selection: Selection = {
      tacos: ['tacos-Bistec', 'tacos-Pastor', 'tacos-Pastor'],
      agua: ['agua-Horchata'],
    };
    expect(optionsOf(rules, selection)).toEqual([
      { optionId: 'tacos-Pastor', qty: 2 },
      { optionId: 'tacos-Bistec' },
      { optionId: 'agua-Horchata' },
    ]);
  });

  it('prices a repeat once per time taken: 2 x $5.00 on Pastor', () => {
    const selection: Selection = { tacos: ['tacos-Pastor', 'tacos-Pastor'] };
    const extras = takenOptions(rules, selection).reduce((sum, o) => sum + (o.price_delta ?? 0), 0);
    expect(extras).toBe(1000);
  });

  it('gives back a line that took Pastor twice, never past the group max', () => {
    const line = {
      modifiers: [
        { group_id: 'tacos', option_id: 'tacos-Pastor', name: 'Pastor', qty: 2 },
        { group_id: 'agua', option_id: 'agua-Jamaica', name: 'Jamaica' },
      ],
    };
    expect(selectionOf(line, rules)).toEqual({
      tacos: ['tacos-Pastor', 'tacos-Pastor'],
      agua: ['agua-Jamaica'],
    });
    const many = {
      modifiers: [{ group_id: 'tacos', option_id: 'tacos-Pastor', name: 'Pastor', qty: 5 }],
    };
    expect(selectionOf(many, rules)).toEqual({ tacos: ['tacos-Pastor', 'tacos-Pastor'] });
  });
});
