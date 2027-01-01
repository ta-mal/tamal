import { describe, expect, it } from 'vitest';
import {
  centavos,
  decimal,
  type ExpenseCategory,
  type Ingredient,
  type PurchaseLine,
  type PurchaseOrder,
  type PurchaseSummary,
} from '@tamal/api-client';
import {
  type Answer,
  asksHolds,
  type Came,
  comesIn,
  decision,
  notBrought,
  offered,
  ofSupplier,
  orderCategories,
  orderOf,
  pick,
  seenAs,
  split,
  type Same,
  startAnswer,
  taken,
  tellApart,
  twinsOf,
  typedByHand,
  withInvoice,
} from './purchases';
import { PURCHASING_ES as T } from './purchasingStrings';

const ing = (id: string, more: Partial<Ingredient> = {}): Ingredient => ({
  id,
  name: id,
  base_unit: 'g',
  yield_pct: decimal('100'),
  version: 1,
  ...more,
});
const line = (more: Partial<PurchaseLine> = {}): PurchaseLine => ({
  id: 'l1',
  description: 'JITOM SALAD 10K',
  match: 'unmatched',
  qty: decimal('2'),
  unit: 'caja',
  unit_price: decimal('310'),
  line_total: centavos(62000),
  ...more,
});
const jitomate = ing('jitomate', { current_cost: decimal('0.028') });
const cola = ing('cola', {
  base_unit: 'pza',
  purchase_units: [{ name: 'caja', qty_base: decimal('24'), is_default: true }],
});
const all = new Map([jitomate, cola].map((i) => [i.id, i]));
const said = (l: PurchaseLine, i: Ingredient, more: Partial<Answer> = {}): Answer => ({
  ...startAnswer(l, all),
  ...pick(l, i),
  ...more,
});

describe('what a line starts as', () => {
  const box = { ingredient_id: 'jitomate', qty_per_unit: decimal('10000') };

  it('a guess is asked with its box written; a known line is ready', () => {
    const guess = startAnswer(line({ ...box, match: 'suggested' }), all);
    expect(guess).toMatchObject({ done: false, guess: true, id: 'jitomate', holds: '10' });
    expect(startAnswer(line({ ...box, match: 'matched' }), all).done).toBe(true);
  });

  it('known but nobody said what the box holds: only that is asked', () => {
    const a = startAnswer(line({ ingredient_id: 'jitomate', match: 'matched' }), all);
    expect(a).toMatchObject({ done: false, guess: false, id: 'jitomate', holds: '' });
  });

  it('a learned expense or a learned "left out" is ready; a suggested category is only that', () => {
    const spent = line({ match: 'matched', expense_category_id: 'c1' });
    expect(startAnswer(spent, all)).toMatchObject({ done: true, what: 'other', category: 'c1' });
    const out = startAnswer(line({ match: 'matched' }), all);
    expect(out).toMatchObject({ done: true, what: 'other', category: null });
    const maybe = startAnswer(line({ expense_category_id: 'c1' }), all);
    expect(maybe).toMatchObject({ done: false, what: 'ingredient', id: null, category: 'c1' });
  });

  it('an ingredient that is no longer there is asked again', () => {
    const a = startAnswer(line({ ingredient_id: 'gone', match: 'matched' }), all);
    expect(a).toMatchObject({ done: false, id: null });
  });
});

describe('what comes in', () => {
  it('20 kg at $31 a kilo, against what it cost', () => {
    const l = line();
    const a = said(l, jitomate, { holds: '10' });
    expect(comesIn(l, a, jitomate)).toEqual({
      qty: '20 kg',
      price: '$31.00',
      unit: 'kg',
      before: '$28.00',
    });
    expect(comesIn(l, { ...a, holds: '' }, jitomate)).toBeNull();
    expect(comesIn(l, { ...a, holds: '0' }, jitomate)).toBeNull();
    const same = { ...jitomate, current_cost: decimal('0.031') };
    expect(comesIn(l, a, same)?.before).toBeNull();
  });

  it('a kilo is a kilo, and the ingredient’s own box comes written', () => {
    const kilos = line({ unit: 'kg' });
    expect(asksHolds(kilos, jitomate)).toBe(false);
    expect(decision(kilos, said(kilos, jitomate), jitomate)).toEqual({
      line_id: 'l1',
      ingredient_id: 'jitomate',
    });
    expect(asksHolds(line(), cola)).toBe(true);
    expect(said(line(), cola).holds).toBe('24');
    expect(asksHolds(line({ unit: 'pza' }), jitomate)).toBe(true);
  });

  it('decimals of a box go to the server exact', () => {
    const l = line();
    expect(decision(l, said(l, jitomate, { holds: '9.35' }), jitomate).qty_per_unit).toBe('9350');
  });

  it('what is not an ingredient is an expense or nothing', () => {
    const a = said(line(), jitomate, { what: 'other', category: 'c1' });
    expect(decision(line(), a, undefined)).toEqual({ line_id: 'l1', expense_category_id: 'c1' });
  });
});

it('the parts add up to the lines', () => {
  const parts = [
    { total: 10, category: undefined },
    { total: 20, category: 'Gas' },
    { total: 30, category: 'Gas' },
    { total: 40, category: null },
  ];
  expect(split(parts)).toEqual({ goods: 10, spent: 50, categories: ['Gas'], out: 40 });
});

it('categories: what varies first, without the ones put away', () => {
  const cat = (id: string, kind: 'fixed' | 'variable', is_active = true): ExpenseCategory => ({
    id,
    name: id,
    kind,
    is_active,
    color: 'gris',
    version: 1,
  });
  const some = [cat('renta', 'fixed'), cat('gas', 'variable'), cat('x', 'variable', false)];
  expect(orderCategories(some).map((c) => c.id)).toEqual(['gas', 'renta']);
});

it('quantities read as people say them', () => {
  expect(T.unidad('1', 'caja')).toBe('1 caja');
  expect(T.unidad('2', 'caja')).toBe('2 cajas');
  expect(T.unidad('2', 'costal')).toBe('2 costales');
  expect(T.unidad('10.5', 'kg')).toBe('10.5 kg');
  expect(T.unidad('3', 'l')).toBe('3 L');
  expect(T.faltan(1, true, false)).toBe('Falta aclarar 1 producto y cómo la pagaste');
  expect(T.faltan(0, true, false)).toBe('Falta elegir cómo la pagaste');
  expect(T.faltan(0, true, true)).toBe('Falta elegir su pedido y cómo la pagaste');
  expect(T.faltan(0, false, true)).toBe('Falta elegir su pedido');
  expect(T.faltan(0, false, false)).toBe('Todo aclarado');
});

const bought = (id: string, more: Partial<PurchaseSummary> = {}): PurchaseSummary => ({
  id,
  location_id: 'centro',
  status: 'confirmed',
  capture: 'manual',
  document_date: '2026-12-01',
  total: centavos(62000),
  unmatched_lines: 0,
  goods: [{ ingredient_id: 'jitomate', qty: decimal('20000') }],
  ...more,
});

describe('the same goods, typed by hand and in an invoice', () => {
  const two = [...(bought('x').goods ?? []), { ingredient_id: 'cola', qty: decimal('24') }];
  const list = [
    bought('hand'),
    bought('cancelled', { status: 'reversed' }),
    bought('several', { goods: two }),
    bought('invoice', { capture: 'cfdi', goods: two }),
  ];
  const ids = (came: Came[]) => came.map((c) => `${c.purchase.id} ${c.ingredientId}`);

  it('tells apart what was typed from what an invoice brought', () => {
    expect(ids(typedByHand(list))).toEqual(['hand jitomate', 'several jitomate', 'several cola']);
    expect(ids(withInvoice(list))).toEqual(['invoice jitomate', 'invoice cola']);
  });

  it('leaves out what came from another supplier', () => {
    const all = [bought('nobody'), bought('mine', { supplier_id: 'yo' })];
    expect(ofSupplier([...all, bought('other', { supplier_id: 'otro' })], 'yo')).toEqual(all);
    expect(ofSupplier(all, null)).toEqual(all.slice(0, 1));
  });

  const known = said(line(), jitomate, { done: true });
  const soda = said(line(), cola, { done: true });
  const asked = (answers: Answer[]) =>
    twinsOf(answers, typedByHand(list)).map((x) => x.map((t) => t.purchase.id));

  it('is asked once, and only of a line already known', () => {
    expect(asked([{ ...known, done: false }, known, known, { ...known, what: 'other' }])).toEqual([
      [],
      ['hand', 'several'],
      [],
      [],
    ]);
  });

  it('a delivery of several is asked once, also when the invoice brings a part of it', () => {
    expect(asked([known, soda])).toEqual([['hand', 'several'], []]);
    expect(asked([known, { ...soda, what: 'other' }])).toEqual([['hand', 'several'], []]);
    expect(asked([soda, known])).toEqual([['several'], ['hand']]);
    expect(asked([soda, { ...known, done: false }])).toEqual([['several'], []]);
    const several = bought('several', { goods: two });
    expect(notBrought([known], several)).toEqual(['cola']);
    expect(notBrought([known, soda], several)).toEqual([]);
  });
});

describe('the order an invoice may be a delivery of', () => {
  const order = (id: string, received: string, ...goods: string[]) =>
    ({
      id,
      lines: goods.map((g) => ({
        id: `${id} ${g}`,
        ingredient_id: g,
        received_base: decimal(received),
      })),
    }) as PurchaseOrder;
  const orders = [order('a', '0', 'jitomate', 'cola'), order('b', '0', 'cola')];
  const known = said(line(), jitomate, { done: true });

  it('asked for something that the invoice brings', () => {
    expect(offered([known], orders).map((o) => o.id)).toEqual(['a']);
    expect(offered([{ ...known, done: false }], orders)).toEqual([]);
    expect(offered([{ ...known, what: 'other' }], orders)).toEqual([]);
  });

  it('is another answer when an order or what came of it is not the same', () => {
    const now = seenAs(orders);
    expect(seenAs([...orders])).toBe(now);
    expect(seenAs(orders.slice(1))).not.toBe(now);
    expect(seenAs([order('a', '5', 'jitomate', 'cola'), ...orders.slice(1)])).not.toBe(now);
  });

  it('counts for the order of what it cancels, not of what nobody answered about', () => {
    const typed = typedByHand([
      bought('one', { purchase_order_id: 'a' }),
      bought('two', { purchase_order_id: 'b' }),
      bought('loose'),
    ]);
    const cancels = (same: Same) => taken(typed, same).map((t) => t.purchase.id);
    expect(cancels({})).toEqual([]);
    expect(cancels({ one: 'apart', loose: 'same' })).toEqual(['loose']);
    expect(cancels({ two: 'order' })).toEqual(['two']);
    expect(orderOf(taken(typed, { one: 'apart', two: 'order' }), orders)?.id).toBe('b');
    expect(orderOf(taken(typed, { loose: 'same' }), orders)).toBeUndefined();
    expect(orderOf(taken(typed, { one: 'order' }), orders.slice(1))).toBeUndefined();
  });

  it('is told from another that reads the same with as little as it takes', () => {
    expect(tellApart([['a', 'a, x', 'a 9:00']])).toEqual(['a']);
    expect(
      tellApart([
        ['a', 'a, x', 'a 9:00'],
        ['a', 'a', 'a 9:01'],
        ['b', 'b', 'b 9:02'],
      ]),
    ).toEqual(['a, x', 'a', 'b']);
    expect(
      tellApart([
        ['a', 'a', 'a 9:00', 'a 9:00:01'],
        ['a', 'a', 'a 9:00', 'a 9:00:02'],
        ['a', 'a', 'a 9:05', 'a 9:05:00'],
      ]),
    ).toEqual(['a 9:00:01', 'a 9:00:02', 'a 9:05']);
    const more = T.suPedido.ademas(['3 kg de Sal', '1 kg de Ajo', 'x', 'y']);
    expect(more).toBe('. Además 3 kg de Sal, 1 kg de Ajo y 2 más');
  });
});
