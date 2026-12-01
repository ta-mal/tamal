import {
  centavos,
  decimal,
  type MenuCategory,
  type MenuItem,
  type ModifierGroup,
  type Order,
} from '@tamal/api-client';
import {
  addLine,
  openOrder,
  removeLine,
  replaceLine,
  sendLines,
  voidLine,
} from '@tamal/pos-documents';
import {
  DEVICES,
  GROUPS,
  id,
  ITEMS,
  LOCATION,
  STAFF,
  T0,
  TABLES,
} from '@tamal/pos-documents/testing';
import { describe, expect, it } from 'vitest';
import { es } from '../../../strings';
import {
  factsOf,
  pieces,
  qtyOf,
  sentLines,
  unsentByItem,
  unsentByStation,
  unsentRows,
  wholeQty,
} from './lines';
import { byCategory, fold, indexMenu, isAvailable, search } from './menu';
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

const [ANA] = STAFF;
const at = (seconds: number) => ({ by: ANA, deviceId: DEVICES[0], now: T0 + seconds * 1000 });

function nth<T>(items: readonly T[], n: number): T {
  const item = items[n];
  if (item === undefined) throw new Error(`no item ${n}`);
  return item;
}

const TACO = nth(ITEMS, 0); // Tortilla (one of one) and Extras (up to three)
const GRINGA = nth(ITEMS, 1); // Extras only
const AGUA = nth(ITEMS, 2); // no options, no station
const KILO = nth(ITEMS, 3);
const BEER = nth(ITEMS, 4);
const [TORTILLA, EXTRAS] = [nth(GROUPS, 0), nth(GROUPS, 1)];
const [MAIZ, HARINA] = [id(5, 1), id(5, 2)];
const [QUESO, SIN_CEBOLLA, PINA] = [id(5, 3), id(5, 4), id(5, 5)];

describe('the options of a dish', () => {
  const rules = rulesOf(TACO, GROUPS);
  const [tortilla, extras] = [nth(rules, 0), nth(rules, 1)];

  it('reads the rule of each group, in the order the dish names them', () => {
    expect(rules.map((rule) => [rule.group.name, rule.min, rule.max])).toEqual([
      ['Tortilla', 1, 1],
      ['Extras', 0, 3],
    ]);
    expect(isSingleChoice(tortilla)).toBe(true);
    expect(isSingleChoice(extras)).toBe(false);
    expect(needsChoice(rules)).toBe(true);
    expect(needsChoice(rulesOf(GRINGA, GROUPS))).toBe(false);
    expect(rulesOf(AGUA, GROUPS)).toEqual([]);
    expect(es.pos.item.rule(1, 1)).toBe('Obligatorio · elige 1');
    expect(es.pos.item.rule(0, 3)).toBe('Opcional · hasta 3');
    expect(es.pos.item.rule(1, 2)).toBe('Obligatorio · elige de 1 a 2');
  });

  it('leaves out what the manager archived, and keeps the options in their order', () => {
    const shuffled: ModifierGroup = {
      ...EXTRAS,
      options: [
        { id: 'c', name: 'Cilantro', sort_order: 3 },
        { id: 'x', name: 'Ya no', sort_order: 1, is_active: false },
        { id: 'a', name: 'Aguacate', sort_order: 2 },
      ],
    };
    const [rule] = rulesOf(GRINGA, [shuffled]);
    expect(rule?.options.map((option) => option.name)).toEqual(['Aguacate', 'Cilantro']);
    expect(rulesOf(TACO, [TORTILLA, { ...EXTRAS, is_active: false }])).toHaveLength(1);
    // A group the device does not have (the menu is ahead of it) is not asked for.
    expect(rulesOf(TACO, [EXTRAS]).map((each) => each.group.name)).toEqual(['Extras']);
  });

  it('never lets the most be below the least', () => {
    const odd: ModifierGroup = { ...TORTILLA, min_select: 2, max_select: 1 };
    expect(rulesOf(TACO, [odd])[0]).toMatchObject({ min: 2, max: 2 });
    const bare: ModifierGroup = { id: TORTILLA.id, name: 'Sin reglas', options: [], version: 1 };
    expect(rulesOf(TACO, [bare])[0]).toMatchObject({ min: 0, max: 1 });
  });

  it('one of one: choosing another replaces it, and it cannot be left empty again', () => {
    let selection: Selection = {};
    expect(missing(rules, selection)).toEqual([tortilla]);
    selection = toggle(selection, tortilla, MAIZ);
    expect(missing(rules, selection)).toEqual([]);
    selection = toggle(selection, tortilla, HARINA);
    expect(selection[TORTILLA.id]).toEqual([HARINA]);
    // Tapping the chosen one again keeps it: the dish needs a tortilla.
    expect(toggle(selection, tortilla, HARINA)).toBe(selection);
  });

  it('several of a group: a tap adds or takes off, up to the most allowed', () => {
    const two: GroupRule = { ...extras, max: 2 };
    let selection: Selection = {};
    selection = toggle(selection, two, QUESO);
    selection = toggle(selection, two, PINA);
    expect(isFull(selection, two)).toBe(true);
    // Full: a third changes nothing.
    expect(toggle(selection, two, SIN_CEBOLLA)).toBe(selection);
    selection = toggle(selection, two, QUESO);
    expect(selection[EXTRAS.id]).toEqual([PINA]);
    expect(isTaken(selection, two, PINA)).toBe(true);
    expect(isFull(selection, two)).toBe(false);
  });

  it('an optional one of one can be taken off again', () => {
    const optional: GroupRule = { ...extras, max: 1 };
    let selection = toggle({}, optional, QUESO);
    selection = toggle(selection, optional, PINA);
    expect(selection[EXTRAS.id]).toEqual([PINA]);
    selection = toggle(selection, optional, PINA);
    expect(selection[EXTRAS.id]).toEqual([]);
  });

  it('hands the write layer the options in the menu order, whatever the order of the taps', () => {
    let selection = toggle({}, extras, PINA);
    selection = toggle(selection, extras, QUESO);
    selection = toggle(selection, tortilla, HARINA);
    expect(optionsOf(rules, selection)).toEqual([
      { optionId: HARINA },
      { optionId: QUESO },
      { optionId: PINA },
    ]);
    expect(takenOptions(rules, selection).map((option) => option.name)).toEqual([
      'Harina',
      'Queso',
      'Piña',
    ]);
    // What the screen let through is what the write layer accepts.
    const order = addLine(
      openOrder({ location: LOCATION, folio: 'A-1', channel: 'counter' }, at(0)),
      { item: TACO, groups: GROUPS, options: optionsOf(rules, selection) },
      at(1),
    );
    expect(order.lines?.[0]?.modifiers?.map((modifier) => modifier.name)).toEqual([
      'Harina',
      'Queso',
      'Piña',
    ]);
  });

  it('reads back what a line chose, without what the menu no longer offers', () => {
    const order = addLine(
      openOrder({ location: LOCATION, folio: 'A-1', channel: 'counter' }, at(0)),
      { item: TACO, groups: GROUPS, options: [{ optionId: MAIZ }, { optionId: QUESO }] },
      at(1),
    );
    const line = nth(order.lines ?? [], 0);
    expect(selectionOf(line, rules)).toEqual({ [TORTILLA.id]: [MAIZ], [EXTRAS.id]: [QUESO] });
    const without: ModifierGroup = {
      ...EXTRAS,
      options: EXTRAS.options.filter((option) => option.id !== QUESO),
    };
    expect(selectionOf(line, rulesOf(TACO, [TORTILLA, without]))).toEqual({
      [TORTILLA.id]: [MAIZ],
    });
  });
});

describe('the menu', () => {
  const category = (n: number, name: string, more: Partial<MenuCategory> = {}): MenuCategory => ({
    id: id(6, n),
    name,
    sort_order: n,
    version: 1,
    ...more,
  });
  const dish = (n: number, name: string, more: Partial<MenuItem> = {}): MenuItem => ({
    id: id(3, 100 + n),
    category_id: id(6, 1),
    kind: 'dish',
    name,
    price: centavos(1000),
    tax_rate: decimal('0.16'),
    version: 1,
    ...more,
  });
  const menu = [
    dish(1, 'Taco al pastor', { short_name: 'PASTOR' }),
    dish(2, 'Costra de taco'),
    dish(3, 'Agua de limón', { category_id: id(6, 2) }),
    dish(4, 'Piña colada', { category_id: id(6, 2), sku: 'BEB-014' }),
    dish(5, 'Jalapeños rellenos'),
    dish(6, 'Café de olla', { category_id: id(6, 9) }),
  ];
  const index = indexMenu(menu);
  const found = (query: string) => search(index, query).map((item) => item.name);

  it('forgives accents, capitals and the ñ', () => {
    expect(fold('Piña')).toBe('pina');
    expect(found('limon')).toEqual(['Agua de limón']);
    expect(found('PIÑA')).toEqual(['Piña colada']);
    expect(found('pina')).toEqual(['Piña colada']);
    expect(found('jalapenos')).toEqual(['Jalapeños rellenos']);
    expect(found('cafe')).toEqual(['Café de olla']);
  });

  it('matches every word typed, in any order, and the short name and the code too', () => {
    expect(found('pastor taco')).toEqual(['Taco al pastor']);
    expect(found('taco zzz')).toEqual([]);
    expect(found('beb 014')).toEqual(['Piña colada']);
    expect(found('PASTOR')).toEqual(['Taco al pastor']);
  });

  it('puts first the dishes where a word starts with what was typed', () => {
    const more = indexMenu([dish(7, 'Costra con extra de taco'), ...menu, dish(8, 'Guacataco')]);
    expect(search(more, 'tac').map((item) => item.name)).toEqual([
      'Costra con extra de taco',
      'Taco al pastor',
      'Costra de taco',
      'Guacataco',
    ]);
    // Inside a word counts, after the rest.
    expect(found('lapeñ')).toEqual(['Jalapeños rellenos']);
  });

  it('finds nothing for nothing typed', () => {
    expect(found('')).toEqual([]);
    expect(found('   ')).toEqual([]);
    expect(found('·-')).toEqual([]);
  });

  it('groups the dishes by category, in the manager order, leaving out empty categories', () => {
    const groups = byCategory(
      [category(2, 'Bebidas'), category(1, 'Tacos'), category(3, 'Postres')],
      menu,
    );
    expect(groups.map(({ category: each, items }) => [each.name, items.length])).toEqual([
      ['Bebidas', 2],
      ['Tacos', 3],
    ]);
  });

  it('knows what can be sold now', () => {
    expect(isAvailable(dish(1, 'x'))).toBe(true);
    expect(isAvailable(dish(1, 'x', { is_available: false }))).toBe(false);
    expect(isAvailable(dish(1, 'x', { is_active: false }))).toBe(false);
  });

  it('searches a menu of 300 dishes fast enough to follow the typing', () => {
    const big = indexMenu(
      Array.from({ length: 300 }, (_, n) =>
        dish(n, `${nth(['Taco', 'Torta', 'Agua', 'Postre'], n % 4)} número ${n} de la casa`),
      ),
    );
    const started = performance.now();
    for (const query of ['t', 'ta', 'tac', 'taco', 'taco 1', 'taco 12', 'casa agua', 'zzz']) {
      search(big, query);
    }
    // Eight keystrokes in less than three frames, on a machine that may be busy with other
    // tests: on a quiet one they take well under a millisecond each.
    expect(performance.now() - started).toBeLessThan(50);
    expect(search(big, 'taco')).toHaveLength(75);
  });
});

describe('the lines of the ticket', () => {
  const open = (): Order =>
    openOrder(
      { location: LOCATION, folio: 'A-0001', channel: 'dine_in', table: TABLES[0], guests: 4 },
      at(0),
    );
  const keys = (order: Order) => unsentRows(order).map((row) => row.key);
  const shown = (order: Order) =>
    unsentRows(order).map((row) => `${row.line.qty} ${row.line.name}`);

  it('reads whole quantities, and leaves what is sold by weight alone', () => {
    expect(wholeQty(decimal('3'))).toBe(3);
    expect(wholeQty(decimal('0.75'))).toBeNull();
    expect(wholeQty(decimal('12'))).toBe(12);
    expect(qtyOf(7)).toBe('7');
    expect(() => qtyOf(0)).toThrow(RangeError);
    expect(() => qtyOf(1.5)).toThrow(RangeError);
  });

  it('keeps a row in its place, with its key, while its quantity changes', () => {
    let order = addLine(open(), { item: AGUA }, at(1));
    order = addLine(order, { item: BEER }, at(2));
    order = addLine(order, { item: GRINGA, groups: GROUPS }, at(3));
    const before = keys(order);
    expect(shown(order)).toEqual(['1 Agua de jamaica', '1 Cerveza', '1 Gringa']);

    // One more of the first row: on the document, a new line at the end.
    const first = nth(unsentRows(order), 0).line;
    order = replaceLine(order, first.id, { item: AGUA, qty: decimal('2') }, at(10));
    expect(order.lines?.at(-1)?.name).toBe('Agua de jamaica');
    expect(shown(order)).toEqual(['2 Agua de jamaica', '1 Cerveza', '1 Gringa']);
    expect(keys(order)).toEqual(before);

    // And again, and again: the row is still the first, with the key it started with.
    for (const [second, qty] of [
      [11, '3'],
      [12, '4'],
    ] as const) {
      const current = nth(unsentRows(order), 0).line;
      order = replaceLine(order, current.id, { item: AGUA, qty: decimal(qty) }, at(second));
    }
    expect(shown(order)).toEqual(['4 Agua de jamaica', '1 Cerveza', '1 Gringa']);
    expect(keys(order)).toEqual(before);
    expect(nth(unsentRows(order), 0).line.id).not.toBe(first.id);
  });

  it('a tap that joins an earlier line keeps that line where it was', () => {
    let order = addLine(open(), { item: BEER, merge: true }, at(1));
    order = addLine(order, { item: AGUA, merge: true }, at(2));
    const before = keys(order);
    order = addLine(order, { item: BEER, merge: true }, at(3));
    expect(shown(order)).toEqual(['2 Cerveza', '1 Agua de jamaica']);
    expect(keys(order)).toEqual(before);
  });

  it('a row edited into something else keeps its place too', () => {
    let order = addLine(
      open(),
      { item: TACO, groups: GROUPS, options: [{ optionId: MAIZ }] },
      at(1),
    );
    order = addLine(order, { item: BEER }, at(2));
    const before = keys(order);
    const taco = nth(unsentRows(order), 0).line;
    order = replaceLine(
      order,
      taco.id,
      { item: TACO, groups: GROUPS, options: [{ optionId: HARINA }], note: 'sin cebolla' },
      at(9),
    );
    expect(shown(order)).toEqual(['1 Taco al pastor', '1 Cerveza']);
    expect(nth(unsentRows(order), 0).line.note).toBe('sin cebolla');
    expect(keys(order)).toEqual(before);
  });

  it('a dish taken off and ordered again later is a new row, at the end', () => {
    let order = addLine(open(), { item: AGUA }, at(1));
    order = addLine(order, { item: BEER }, at(2));
    const [agua] = keys(order);
    order = removeLine(order, nth(unsentRows(order), 0).line.id, at(3));
    expect(shown(order)).toEqual(['1 Cerveza']);
    order = addLine(order, { item: AGUA }, at(60));
    expect(shown(order)).toEqual(['1 Cerveza', '1 Agua de jamaica']);
    expect(keys(order)).not.toContain(agua);
  });

  it('two rows changed in the same millisecond each keep their own place and key', () => {
    let order = addLine(open(), { item: AGUA }, at(1));
    order = addLine(order, { item: BEER }, at(2));
    const before = keys(order);
    const [agua, beer] = unsentRows(order).map((row) => row.line);
    if (!agua || !beer) throw new Error('two rows');
    order = replaceLine(order, beer.id, { item: BEER, qty: decimal('2') }, at(5));
    order = replaceLine(order, agua.id, { item: AGUA, qty: decimal('2') }, at(5));
    expect(shown(order)).toEqual(['2 Agua de jamaica', '2 Cerveza']);
    expect(keys(order)).toEqual(before);
  });

  it('a row keeps its place when the clock of the device was set back', () => {
    let order = addLine(open(), { item: AGUA }, at(100));
    order = addLine(order, { item: BEER }, at(101));
    const before = keys(order);
    const agua = nth(unsentRows(order), 0).line;
    // The replacement is "older" than the line it replaced.
    order = replaceLine(order, agua.id, { item: AGUA, qty: decimal('2') }, at(50));
    expect(keys(order)).toEqual(before);
    expect(shown(order)).toEqual(['2 Agua de jamaica', '1 Cerveza']);
  });

  it('shows what was sent, cancelled or not, and never what was taken back before', () => {
    let order = addLine(open(), { item: AGUA }, at(1));
    order = addLine(order, { item: BEER }, at(2));
    order = addLine(order, { item: KILO }, at(3));
    order = removeLine(order, nth(unsentRows(order), 0).line.id, at(4));
    order = sendLines(order, undefined, at(5));
    order = addLine(order, { item: GRINGA, groups: GROUPS }, at(6));
    const beer = nth(sentLines(order), 0);
    order = voidLine(order, beer.id, { reasonCode: 'wrong_item', wasPrepared: true }, at(7));
    expect(sentLines(order).map((line) => [line.name, line.void != null])).toEqual([
      ['Cerveza', true],
      ['Carnitas por kilo', false],
    ]);
    expect(shown(order)).toEqual(['1 Gringa']);
  });

  it('counts what waits: by dish for the menu, by station for the ticket, and in all', () => {
    let order = addLine(open(), { item: AGUA, qty: decimal('3') }, at(1));
    order = addLine(order, { item: AGUA, note: 'sin hielo' }, at(2));
    order = addLine(order, { item: KILO, qty: decimal('0.75') }, at(3));
    order = addLine(order, { item: BEER }, at(4));
    order = sendLines(order, [nth(order.lines ?? [], 3).id], at(5));

    expect(Object.fromEntries(unsentByItem(order))).toEqual({ [AGUA.id]: 4, [KILO.id]: 1 });
    expect(pieces(order.lines ?? [])).toBe(3 + 1 + 1 + 1);
    const stations = [
      { id: id(6, 8), name: 'Barra' },
      { id: id(6, 9), name: 'Cocina' },
    ];
    // Agua de jamaica has no station: it is on the ticket, and waits for none.
    expect(unsentByStation(unsentRows(order), stations)).toEqual([{ name: 'Cocina', count: 1 }]);
  });

  it('gives back the facts of a line, to order the same again', () => {
    const order = addLine(
      open(),
      {
        item: TACO,
        groups: GROUPS,
        options: [{ optionId: HARINA }, { optionId: QUESO, qty: 2 }],
        note: 'bien dorado',
        seat: 3,
      },
      at(1),
    );
    const line = nth(order.lines ?? [], 0);
    expect(factsOf(line)).toEqual({
      menuItemId: TACO.id,
      options: [
        { optionId: HARINA, qty: 1 },
        { optionId: QUESO, qty: 2 },
      ],
      note: 'bien dorado',
      seat: 3,
      checkId: order.checks[0]?.id,
    });
  });
});
