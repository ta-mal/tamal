import type { MenuItem, ModifierGroup, Order, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { counts, inputOf, pieces, ticketRows, unsentByItem, unsentRows, wholeQty } from './lines';
import { fold, indexMenu, isAvailable, search } from './menu';
import {
  type GroupRule,
  isFull,
  isSingleChoice,
  isTaken,
  missing,
  needsChoice,
  optionsOf,
  rulesOf,
  type Selection,
  selectionOf,
  takenOptions,
  toggle,
} from './modifiers';

/** The pure rules of the order screen: the menu's search, the option groups, the ticket's rows. */

const item = (id: string, name: string, extra: Partial<MenuItem> = {}) =>
  ({ id, name, category_id: 'c', price: 5000, ...extra }) as unknown as MenuItem;

const option = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  price_delta: 0,
  ...extra,
});

const group = (id: string, min: number, max: number, names: string[]) =>
  ({
    id,
    name: id,
    min_select: min,
    max_select: max,
    options: names.map((name) => option(`${id}-${name}`, name)),
  }) as unknown as ModifierGroup;

const T0 = Date.parse('2026-12-01T12:00:00Z');
const stamp = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

function line(id: string, seconds: number, extra: Partial<OrderLine> = {}): OrderLine {
  return {
    id,
    menu_item_id: 'taco',
    name: 'Taco',
    qty: '1',
    price: 5000,
    created_at: stamp(seconds),
    amounts: { gross: 5000, net: 5000, discount: 0, tax: 0 },
    ...extra,
  } as unknown as OrderLine;
}

const orderOf = (lines: OrderLine[]) => ({ id: 'o1', lines }) as unknown as Order;

describe('search', () => {
  const index = indexMenu([
    item('1', 'Costra de taco'),
    item('2', 'Taco al pastor'),
    item('3', 'Agua de limón', { short_name: 'Limonada' }),
    item('4', 'Piña colada', { sku: 'B-07' }),
  ]);
  const names = (query: string) => search(index, query).map((found) => found.name);

  it('folds accents and capitals', () => {
    expect(fold('Piña')).toBe('pina');
    expect(names('LIMON')).toEqual(['Agua de limón']);
    expect(names('pina')).toEqual(['Piña colada']);
  });

  it('puts the dishes where a word starts with what was typed first', () => {
    const withMid = indexMenu([item('9', 'Mataco'), item('2', 'Taco al pastor')]);
    expect(search(withMid, 'tac').map((found) => found.name)).toEqual(['Taco al pastor', 'Mataco']);
    expect(names('aco')).toEqual(['Costra de taco', 'Taco al pastor']);
  });

  it('needs every word typed, and finds by short name and code', () => {
    expect(names('taco pastor')).toEqual(['Taco al pastor']);
    expect(names('taco limon')).toEqual([]);
    expect(names('limonada')).toEqual(['Agua de limón']);
    expect(names('b-07')).toEqual(['Piña colada']);
  });

  it('matches nothing on a blank query', () => {
    expect(names('')).toEqual([]);
    expect(names('  ,, ')).toEqual([]);
  });
});

describe('what can be tapped', () => {
  it('is a dish that is active and not sold out', () => {
    expect(isAvailable(item('1', 'A'))).toBe(true);
    expect(isAvailable(item('1', 'A', { is_available: false }))).toBe(false);
    expect(isAvailable(item('1', 'A', { is_active: false }))).toBe(false);
  });
});

describe('modifier groups', () => {
  const tortilla = group('tortilla', 1, 1, ['maíz', 'harina']);
  const extras = group('extras', 0, 2, ['queso', 'aguacate', 'piña']);
  const retired = { ...group('old', 0, 1, ['x']), is_active: false } as ModifierGroup;
  const groups = { tortilla, extras, old: retired };
  const taco = item('taco', 'Taco', { modifier_group_ids: ['tortilla', 'extras', 'old', 'gone'] });
  const rules = rulesOf(taco, groups);
  const [rTortilla, rExtras] = rules as [GroupRule, GroupRule];
  const none: Selection = {};

  it('lists the groups in use, in the dish order, with their rule', () => {
    expect(rules.map((rule) => [rule.group.id, rule.min, rule.max])).toEqual([
      ['tortilla', 1, 1],
      ['extras', 0, 2],
    ]);
    expect(isSingleChoice(rTortilla)).toBe(true);
    expect(isSingleChoice(rExtras)).toBe(false);
    expect(needsChoice(rules)).toBe(true);
    expect(needsChoice([rExtras])).toBe(false);
  });

  it('a dish with no groups has no rules', () => {
    expect(rulesOf(item('x', 'X'), groups)).toEqual([]);
  });

  it('never lets max fall below min', () => {
    const odd = { ...group('odd', 2, 1, ['a', 'b']) };
    const [rule] = rulesOf(item('x', 'X', { modifier_group_ids: ['odd'] }), { odd });
    expect(rule?.max).toBe(2);
  });

  it('reports the groups that still need a choice', () => {
    expect(missing(rules, none).map((rule) => rule.group.id)).toEqual(['tortilla']);
    const chosen = toggle(none, rTortilla, 'tortilla-maíz');
    expect(missing(rules, chosen)).toEqual([]);
  });

  it('a single choice swaps and cannot be emptied', () => {
    let selection = toggle(none, rTortilla, 'tortilla-maíz');
    selection = toggle(selection, rTortilla, 'tortilla-harina');
    expect(selection).toEqual({ tortilla: ['tortilla-harina'] });
    expect(toggle(selection, rTortilla, 'tortilla-harina')).toBe(selection);
  });

  it('several choices add, take off, and stop at max', () => {
    let selection = toggle(none, rExtras, 'extras-queso');
    selection = toggle(selection, rExtras, 'extras-aguacate');
    expect(isFull(selection, rExtras)).toBe(true);
    expect(toggle(selection, rExtras, 'extras-piña')).toBe(selection);
    selection = toggle(selection, rExtras, 'extras-queso');
    expect(selection).toEqual({ extras: ['extras-aguacate'] });
    expect(isTaken(selection, rExtras, 'extras-aguacate')).toBe(true);
  });

  it('an optional single choice can be taken off', () => {
    const [optional] = rulesOf(item('x', 'X', { modifier_group_ids: ['salsa'] }), {
      salsa: group('salsa', 0, 1, ['roja']),
    });
    if (optional === undefined) throw new Error('no rule');
    const on = toggle(none, optional, 'salsa-roja');
    expect(toggle(on, optional, 'salsa-roja')).toEqual({ salsa: [] });
  });

  it('hands the write layer the options taken, in the menu order', () => {
    const selection: Selection = {
      extras: ['extras-aguacate', 'extras-queso'],
      tortilla: ['tortilla-maíz'],
    };
    expect(optionsOf(rules, selection)).toEqual([
      { optionId: 'tortilla-maíz' },
      { optionId: 'extras-aguacate' },
      { optionId: 'extras-queso' },
    ]);
    expect(takenOptions(rules, selection).map((taken) => taken.name)).toEqual([
      'maíz',
      'aguacate',
      'queso',
    ]);
  });

  it('gives back what a line chose, leaving out options the menu dropped', () => {
    const chosen = line('l1', 0, {
      modifiers: [
        { group_id: 'tortilla', option_id: 'tortilla-harina', name: 'harina' },
        { group_id: 'extras', option_id: 'extras-queso', name: 'queso' },
        { group_id: 'extras', option_id: 'extras-retirado', name: 'retirado' },
      ],
    });
    expect(selectionOf(chosen, rules)).toEqual({
      tortilla: ['tortilla-harina'],
      extras: ['extras-queso'],
    });
  });
});

describe('quantities', () => {
  it('reads a whole quantity and refuses one by weight', () => {
    expect(wholeQty('3' as never)).toBe(3);
    expect(wholeQty('0.750' as never)).toBeNull();
    expect(wholeQty('' as never)).toBeNull();
  });
});

describe('the ticket rows', () => {
  it('counts a line that is not voided and not replaced', () => {
    expect(counts(line('a', 0))).toBe(true);
    expect(counts(line('a', 0, { superseded_by: 'b' }))).toBe(false);
    expect(counts(line('a', 0, { void: { reason_code: 'not_sent' } as never }))).toBe(false);
  });

  it('shows one row for a line and the lines that replaced it', () => {
    const order = orderOf([
      line('a', 0, { superseded_by: 'b', qty: '1' as never }),
      line('b', 5, { replaces_line_id: 'a', superseded_by: 'c', qty: '2' as never }),
      line('c', 9, { replaces_line_id: 'b', qty: '3' as never }),
    ]);
    const rows = ticketRows(order);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 'a', line: { id: 'c', qty: '3' } });
  });

  it('keeps a changed row where it was, not at the end', () => {
    const order = orderOf([
      line('a', 0, { superseded_by: 'c', menu_item_id: 'taco' }),
      line('b', 3, { menu_item_id: 'agua', name: 'Agua' }),
      line('c', 8, { replaces_line_id: 'a', qty: '2' as never }),
    ]);
    expect(ticketRows(order).map((row) => [row.key, row.line.id])).toEqual([
      ['a', 'c'],
      ['b', 'b'],
    ]);
  });

  it('drops voided lines and survives a chain that loops', () => {
    const order = orderOf([
      line('a', 0, { void: { reason_code: 'not_sent' } as never }),
      line('b', 1, { replaces_line_id: 'c' }),
      line('c', 2, { replaces_line_id: 'b' }),
    ]);
    expect(ticketRows(order)).toHaveLength(2);
  });

  it('splits the rows by whether the kitchen has them', () => {
    const rows = ticketRows(orderOf([line('a', 0), line('b', 1, { sent_at: stamp(2) })]));
    expect(unsentRows(rows).map((row) => row.line.id)).toEqual(['a']);
  });

  it('counts the unsent pieces of each dish, and weight as one', () => {
    const rows = ticketRows(
      orderOf([
        line('a', 0, { qty: '2' as never }),
        line('b', 1, { qty: '3' as never }),
        line('c', 2, { menu_item_id: 'carne', qty: '0.750' as never }),
        line('d', 3, { sent_at: stamp(4), qty: '5' as never }),
      ]),
    );
    expect(unsentByItem(rows)).toEqual(
      new Map([
        ['taco', 5],
        ['carne', 1],
      ]),
    );
    expect(pieces(rows)).toBe(11);
  });

  it('asks to put the same dish on again with another quantity', () => {
    const base = line('a', 0, {
      note: 'sin cebolla',
      seat: 2,
      modifiers: [{ group_id: 'g', option_id: 'o', name: 'x', qty: 2 }],
    });
    expect(inputOf(base, 4)).toEqual({
      menuItemId: 'taco',
      qty: 4,
      unitPrice: 5000,
      // #1930: a dish not on the menu keeps the name and station it was rung with.
      name: 'Taco',
      stationId: null,
      options: [{ optionId: 'o', qty: 2 }],
      note: 'sin cebolla',
      allergy: null,
      seat: 2,
    });
    expect(inputOf(line('b', 0), 1)).toMatchObject({ options: [], note: null, seat: null });
    // #1547: one more of a dish marked "Alergia" keeps the mark.
    const marked = line('c', 0, { allergy: { allergens: ['peanut'], other: false } });
    expect(inputOf(marked, 2).allergy).toEqual({ allergens: ['peanut'], other: false });
  });
});
