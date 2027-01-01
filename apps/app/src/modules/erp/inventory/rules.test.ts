import { describe, expect, it } from 'vitest';
import {
  centavos,
  decimal,
  type DishCost,
  type Ingredient,
  type Recipe,
  type StockItem,
  type StockLevel,
  type VarianceLine,
} from '@tamal/api-client';
import {
  amountOf,
  barOf,
  baseCost,
  bigCost,
  contains,
  countChanges,
  countFindings,
  countNames,
  costPer,
  finePesos,
  haveText,
  isLow,
  type Line,
  levelOf,
  liveMargin,
  micro,
  named,
  netCost,
  newLine,
  newUnit,
  perYield,
  qtyText,
  plainNumber,
  readLine,
  recipeCost,
  recipeRows,
  savedLines,
  savedMargin,
  shownCost,
  stockItems,
  typedCents,
  wire,
  worthFits,
  withLevels,
} from './rules';

const ing = (id: string, more: Partial<Ingredient> = {}): Ingredient => ({
  id,
  name: id,
  base_unit: 'g',
  yield_pct: decimal('100'),
  version: 1,
  ...more,
});
const stock = (id: string, on_hand: string): StockItem => ({
  ingredient_id: id,
  name: id,
  base_unit: 'g',
  on_hand: decimal(on_hand),
  status: 'ok',
});
const dish = (id: string, more: Partial<DishCost> = {}): DishCost => ({
  menu_item_id: id,
  name: id,
  price: centavos(11600),
  price_net: centavos(10000),
  cost: centavos(3000),
  food_cost_pct: decimal('30'),
  target_food_cost_pct: decimal('32'),
  target_source: 'restaurant',
  over_target: false,
  confidence: 'confirmed',
  ...more,
});
const recipe = (target: string, lines: Partial<Recipe['lines'][number]>[] = []): Recipe => ({
  id: `r-${target}`,
  target_kind: 'menu_item',
  target_id: target,
  target_name: target,
  recipe_version: 1,
  effective_from: '2026-12-01',
  yield_qty: decimal('1'),
  status: 'confirmed',
  version: 1,
  lines: lines.map((l, n) => ({
    id: String(n),
    ingredient_id: 'x',
    qty: decimal('1'),
    unit: 'g',
    qty_base: decimal('1'),
    ...l,
  })),
});
const m = (text: string) => micro(text) ?? 0n;

describe('decimals', () => {
  it('reads what the wire sends and what a person types', () => {
    expect(micro('0.089')).toBe(89_000n);
    expect(micro('5.')).toBe(5_000_000n);
    expect(micro('.5')).toBe(500_000n);
    expect(micro('-505.401248')).toBe(-505_401_248n);
    for (const bad of ['', '.', '1.2345678', 'x', null, undefined]) expect(micro(bad)).toBeNull();
    expect(wire(-505_401_248n)).toBe('-505.401248');
    expect(wire(0n)).toBe('0');
  });
  it('shows a quantity in the unit it is read in', () => {
    expect(qtyText(m('4500'), 'g')).toBe('4.5 kg');
    expect(qtyText(m('504.3'), 'g')).toBe('504 g');
    expect(qtyText(m('999.6'), 'g')).toBe('1 kg');
    expect(qtyText(m('1250000'), 'ml')).toBe('1,250 L');
    expect(qtyText(m('2.55'), 'pza')).toBe('2.6 pza');
    expect(qtyText(m('-505.4'), 'g')).toBe('−505 g');
    expect(qtyText(m('-0.2'), 'g')).toBe('0 g');
  });
});

describe('money', () => {
  it('goes from the cost per kg to the wire and back', () => {
    expect(bigCost('0.089', 'g')).toBe('$89.00');
    expect(shownCost('0.0851237', 'g')).toBe('0');
    expect(shownCost('0.085124', 'g')).toBe('85.12');
    expect(baseCost('32.5', 'g')).toBe('0.0325');
    expect(baseCost('3.5', 'pza')).toBe('3.5');
  });
  it('reads pesos as centavos; a gift is 0 and nothing is null', () => {
    expect(typedCents('232')).toBe(23200);
    expect(typedCents('0.07')).toBe(7);
    expect(typedCents('0')).toBe(0);
    expect(typedCents('')).toBeNull();
  });
  it('takes the IVA out of what was paid', () => {
    expect(netCost(23200, true, m('2000'), 'g')).toBe('$100.00');
    expect(netCost(23200, false, m('2000'), 'g')).toBe('$116.00');
    expect(netCost(1000, false, m('3'), 'pza')).toBe('$3.33');
  });
});

describe('the list of insumos', () => {
  const levels = [{ location_id: 'here', min_qty: decimal('1000') }];
  const rows = stockItems(
    [
      ing('Zanahoria', { levels }),
      ing('Arroz', { levels }),
      ing('Ñora'),
      ing('Limón', { levels: [{ location_id: 'there', min_qty: decimal('9000') }] }),
      ing('Salsa', { is_prepared: true }),
      ing('Viejo', { is_active: false }),
    ],
    [stock('Zanahoria', '999'), stock('Arroz', '1000'), stock('Limón', '5')],
    'here',
  );
  it('puts the low ones first, then by name; no stock row is 0', () => {
    expect(rows.map((r) => r.name)).toEqual(['Ñora', 'Zanahoria', 'Arroz', 'Limón']);
    expect(rows.map(isLow)).toEqual([true, true, false, false]);
    expect(rows[0]?.have).toBe(0n);
  });
  it('finds what a count changes, and leaves rounding alone', () => {
    const typed = new Map([
      ['Zanahoria', '1.5'],
      ['Arroz', '1.0003'],
      ['Limón', '0'],
    ]);
    expect(countChanges(rows, typed).map((c) => [c.item.name, wire(c.diff)])).toEqual([
      ['Zanahoria', '501'],
      ['Limón', '-5'],
    ]);
  });
});

describe('the level of an insumo', () => {
  const of = (have: string, min: string | null, max: string | null) => ({
    have: m(have),
    min: micro(min),
    max: micro(max),
  });
  it.each([
    // below zero nobody knows, whatever its levels
    ['-0.000001', '1000', '5000', 'count'],
    ['-5', null, null, 'count'],
    ['999.999999', '1000', '5000', 'under'],
    ['0', '1000', '5000', 'under'],
    // up to 40 % over the minimum, to the last decimal
    ['1000', '1000', '5000', 'low'],
    ['1400', '1000', '5000', 'low'],
    ['1400.000001', '1000', '5000', 'ok'],
    ['0.14', '0.1', '5', 'low'],
    ['0.140001', '0.1', '5', 'ok'],
    ['1200', '1000', null, 'low'],
    // no minimum, or a minimum of zero: nothing to warn of
    ['1', null, '5000', 'ok'],
    ['0', null, null, 'ok'],
    ['0', '0', '5000', 'ok'],
    ['0', '0', '0', 'ok'],
    // a full shelf is never about to run out
    ['1000', '1000', '1000', 'ok'],
    ['999', '1000', '1000', 'under'],
    ['1200', '1000', '1200', 'ok'],
    ['1199', '1000', '1200', 'low'],
  ])('%s with minimum %s and maximum %s is %s', (have, min, max, level) => {
    expect(levelOf(of(have, min, max))).toBe(level);
  });
  it('draws the bar against the maximum, with a line at the minimum', () => {
    expect(barOf(of('700', '3000', '8000'))).toEqual({ value: 7e8, max: 8e9, mark: 3e9 });
    expect(barOf(of('-505', '1500', '5000'))).toEqual({ value: 0, max: 5e9, mark: 1.5e9 });
    expect(barOf(of('700', null, '8000'))).toEqual({ value: 7e8, max: 8e9 });
    expect(barOf(of('700', '0', '8000'))).toEqual({ value: 7e8, max: 8e9 });
    expect(barOf(of('700', '3000', '3000'))).toEqual({ value: 7e8, max: 3e9, mark: 3e9 });
    expect(barOf(of('700', '3000', null))).toBeNull();
    expect(barOf(of('700', '0', '0'))).toBeNull();
  });
  it('never writes a figure below zero', () => {
    expect(haveText(m('-505.4'), 'g')).toBe('—');
    expect(haveText(m('-0.2'), 'g')).toBe('—');
    expect(haveText(m('0'), 'ml')).toBe('0 ml');
    expect(haveText(m('6000'), 'ml')).toBe('6 L');
  });
});

describe('the levels of a branch', () => {
  const kept: StockLevel[] = [
    { location_id: 'a', min_qty: decimal('1'), max_qty: decimal('9'), storage_area_id: 's' },
    { location_id: 'b', min_qty: decimal('2'), tolerance_pct: decimal('5') },
  ];
  it('changes only what is said', () => {
    expect(withLevels(kept, 'a', { min_qty: decimal('4') })).toEqual([
      { ...kept[0], min_qty: '4' },
      kept[1],
    ]);
    expect(withLevels(kept, 'b', { min_qty: null, max_qty: decimal('7') })).toEqual([
      kept[0],
      { ...kept[1], min_qty: null, max_qty: '7' },
    ]);
  });
  it('is added when the branch had none', () => {
    expect(withLevels(kept, 'c', { max_qty: decimal('4') })).toEqual([
      ...kept,
      { location_id: 'c', max_qty: '4' },
    ]);
  });
});

describe('recipes', () => {
  const tortilla = ing('Tortilla de maíz', { current_cost: decimal('0.03') });
  const beef = ing('Carne', { current_cost: decimal('0.2'), yield_pct: decimal('80') });

  it('costs a line by what is bought, not by what is used', () => {
    const { cost, missing } = recipeCost([
      newLine(tortilla, '60', 'g'), // 1.80
      newLine(beef, '0.1', 'kg'), // 100 g clean are 125 g bought: 25.00
    ]);
    expect(finePesos(cost)).toBe('$26.80');
    expect(missing).toBe(0);
    expect(perYield(cost, m('2'))).toBe(cost / 2n);
    expect(perYield(cost, 0n)).toBeNull();
  });
  it('counts what has no cost', () => {
    expect(recipeCost([newLine(ing('x'), '1', null)])).toEqual({ cost: 0n, missing: 1 });
  });
  it('keeps the unit and the yield of a saved line, even a unit of purchase', () => {
    const saved = recipe('d', [
      {
        ingredient_id: 'Carne',
        qty: decimal('0.100000'),
        unit: 'kg',
        qty_base: decimal('100'),
        yield_override_pct: decimal('50'),
      },
      { ingredient_id: 'Carne', qty: decimal('2'), unit: 'caja', qty_base: decimal('4000') },
    ]);
    const lines = savedLines(saved, new Map([['Carne', beef]]));
    expect(lines.map((l) => [l.qty, l.unit, l.yieldPct])).toEqual([
      ['0.1', 'kg', '50'],
      ['2', 'caja', null],
    ]);
    const one = (l: Line | undefined, qty: string) =>
      l === undefined ? '' : finePesos(recipeCost([{ ...l, qty }]).cost);
    expect(one(lines[0], '0.1')).toBe('$40.00');
    expect(one(lines[1], '1')).toBe('$500.00');
  });
  it('a preparation cannot carry itself', () => {
    const of = new Map([['salsa', recipe('salsa', [{ ingredient_id: 'base' }])]]);
    expect(contains(of, 'salsa', 'base')).toBe(true);
    expect(contains(of, 'base', 'salsa')).toBe(false);
  });
  it('orders: no recipe, no cost, furthest under the goal, preparations', () => {
    const over = (id: string, pct: string) =>
      dish(id, { food_cost_pct: decimal(pct), over_target: true });
    const none = { cost: null, food_cost_pct: null, confidence: 'missing' as const };
    const dishes = [dish('bien'), over('mal', '40'), over('peor', '60')];
    const all = [...dishes, dish('sin costo', none), dish('sin receta', none)];
    const recipes = ['bien', 'mal', 'peor', 'sin costo'].map((id) => recipe(id));
    const rows = recipeRows(all, [ing('Adobo', { is_prepared: true }), ing('Sal')], recipes);
    expect(rows.map((r) => r.name)).toEqual([
      'sin receta',
      'sin costo',
      'peor',
      'mal',
      'bien',
      'Adobo',
    ]);
  });
  it('the margin and its goal are what is left of the cost and its target', () => {
    expect(savedMargin(dish('x'))).toEqual({ pct: '70%', goal: '68%', reaches: true });
    // rounding never lifts a dish to its goal
    const near = dish('x', { food_cost_pct: decimal('32.01'), over_target: true });
    expect(savedMargin(near)).toEqual({ pct: '67.9%', goal: '68%', reaches: false });
    expect(liveMargin(dish('x'), 45_000_000_000_000n)).toEqual({
      pct: '55%',
      goal: '68%',
      reaches: false,
    });
    expect(liveMargin(dish('x', { price_net: centavos(0) }), 1n)).toBeNull();
  });
});

it.each([
  ['1,500', '1500'],
  ['12,500.75', '12500.75'],
  ['1,250,000', '1250000'],
  ['1,5', '1.5'],
  ['0,500', '0.500'],
  ['1.500', '1.500'],
])('a typed %s is %s', (typed, plain) => {
  expect(plainNumber(typed)).toBe(plain);
});

describe('the written line', () => {
  const pool = ['Tortilla de maíz', 'Jitomate', 'Limón', 'Sal', 'Salsa verde'].map((n) => ing(n));
  const read = (text: string) => {
    const { qty, unit, name, exact } = readLine(text, pool);
    return [qty, unit, name, exact?.name ?? null];
  };
  it.each([
    ['60 g tortilla', ['60', 'g', 'tortilla', 'Tortilla de maíz']],
    ['0,5 kilos de jitomate', ['0.5', 'kg', 'jitomate', 'Jitomate']],
    ['1,500 g jitomate', ['1500', 'g', 'jitomate', 'Jitomate']],
    ['2 litros de limon', ['2', 'L', 'limon', 'Limón']],
    ['3 jitomates', ['3', null, 'jitomates', 'Jitomate']],
    ['sal', [null, null, 'sal', 'Sal']],
    ['g', [null, null, 'g', null]],
    ['20 g chile raro', ['20', 'g', 'chile raro', null]],
    ['', [null, null, '', null]],
  ])('%s', (text, wanted) => {
    expect(read(text)).toEqual(wanted);
  });
  it('a line keeps the small unit; one that does not fit is ignored', () => {
    expect(newLine(ing('x'), '0.5', 'kg')).toMatchObject({ qty: '500', unit: 'g' });
    expect(newLine(ing('x'), '2', 'pza')).toMatchObject({ qty: '2', unit: 'g' });
    expect(newLine(ing('x'), null, null).qty).toBe('');
  });
});

describe('counts (#208)', () => {
  const line = (diff: string, value: number | null, over: boolean, unit: 'g' | 'pza' = 'g') =>
    ({
      ingredient_id: `${diff} ${unit}`,
      name: 'Res',
      base_unit: unit,
      expected_qty: decimal('1000'),
      counted_qty: decimal('1000'),
      difference_qty: decimal(diff),
      difference_value: value === null ? null : centavos(value),
      tolerance_pct: decimal('3'),
      over_tolerance: over,
      waste_qty: decimal('0'),
    }) satisfies VarianceLine;

  it('adds up what was missing beyond the tolerance, never a surplus or a small one', () => {
    const got = countFindings([
      line('-2000', -39000, true),
      line('-20', -100, false),
      line('-50', null, true), // no cost: it is missing and adds nothing
      line('0', 0, false),
      line('-0.4', -1, true), // under a gram: rounding
      line('0.04', 0, true, 'pza'),
      line('300', 5000, true),
    ]);
    expect(got.missing).toBe(39000);
    expect(got.over.map((x) => x.diff)).toEqual([-2_000_000_000n, -50_000_000n, 300_000_000n]);
    expect(got.small.map((x) => x.line.difference_value)).toEqual([-100]);
    expect(countFindings([]).missing).toBe(0);
  });

  it('names each count by its business day, with the hour or the year only when needed', () => {
    expect(
      countNames(
        [
          '2026-12-20T09:00:00Z', // 03:00: still the night of the 19th
          '2026-12-19T20:05:00Z',
          '2026-12-12T20:00:00Z',
          '2025-12-12T20:00:00Z',
        ],
        '2026-12-24',
      ),
    ).toEqual(['19 dic, 03:00', '19 dic, 14:05', '12 dic', '12 dic 2025']);
  });
});

describe('the unit of a new ingredient', () => {
  const unit = (...args: Parameters<typeof newUnit>) => {
    const made = newUnit(...args);
    if ('bad' in made) throw new Error(`bad ${String(made.bad)}`);
    return made;
  };
  const inBase = (typed: string, size: bigint) => {
    const value = amountOf(typed, size);
    return value === null ? null : wire(value);
  };

  it('two boxes of 12 cans of 355 ml are 8520 ml', () => {
    const box = unit('caja', [
      { qty: '12', unit: 'lata' },
      { qty: '355', unit: 'ml' },
    ]);
    expect(box.base).toBe('ml');
    expect(box.packs.map((p) => [p.name, wire(p.size)])).toEqual([
      ['caja', '4260'],
      ['lata', '355'],
    ]);
    expect(inBase('2', box.size)).toBe('8520');
    expect(wire(costPer('213', box.size))).toBe('0.05');
  });

  it('weights, pieces and decimals stay exact', () => {
    expect(inBase('3', unit('bolsa', [{ qty: '1.5', unit: 'kg' }]).size)).toBe('4500');
    expect(inBase('2.5', unit('paquete', [{ qty: '20', unit: 'pza' }]).size)).toBe('50');
    expect(inBase('0.1', unit('costal', [{ qty: '0.3', unit: 'g' }]).size)).toBe('0.03');
    expect(inBase('1.25', unit('L', []).size)).toBe('1250');
    expect(inBase('7', unit('g', []).size)).toBe('7');
    expect(unit('pza', [])).toEqual({ base: 'pza', size: 1_000_000n, packs: [] });
    expect(wire(costPer('32.5', unit('kg', []).size))).toBe('0.0325');
  });

  it('says which pack has no amount', () => {
    const cans = { qty: '12', unit: 'lata' } as const;
    expect(newUnit('caja', [{ qty: '', unit: 'pza' }])).toEqual({ bad: 0 });
    expect(newUnit('caja', [{ qty: '0', unit: 'pza' }])).toEqual({ bad: 0 });
    expect(newUnit('caja', [cans, { qty: '', unit: 'ml' }])).toEqual({ bad: 1 });
    expect(newUnit('caja', [cans])).toEqual({ bad: 1 });
  });

  it('refuses what the database does not keep', () => {
    // a pack is under 10,000,000,000 base units, and an amount under 1,000,000,000,000
    expect(unit('caja', [{ qty: '9999999.999999', unit: 'kg' }]).size).toBe(9_999_999_999_999_000n);
    expect(newUnit('caja', [{ qty: '10000000', unit: 'kg' }])).toEqual({ bad: 0 });
    const least = { qty: '0.000001', unit: 'g' } as const;
    expect(unit('caja', [least]).size).toBe(1n);
    expect(newUnit('caja', [{ qty: '0.000001', unit: 'lata' }, least])).toEqual({ bad: 0 });
    expect(inBase('999999999.999999', unit('kg', []).size)).toBe('999999999999.999');
    expect(amountOf('100', 10n ** 16n)).toBeNull();
    expect(amountOf('0.1', 1n)).toBeNull(); // it would be stored as nothing
    expect(amountOf('', 1n)).toBe(0n);
    expect(worthFits(10n ** 18n - 1n, 1_000_000n)).toBe(true); // $1 each: 100 trillion centavos
    expect(worthFits(10n ** 18n - 1n, 1_000_000_000n)).toBe(false);
  });

  it('finds a name whatever its capitals, accents and spaces', () => {
    const all = [{ name: 'Cremería  del Norte' }];
    expect(named(all, ' CREMERIA DEL norte ')).toBe(all[0]);
    expect(named(all, 'Cremería')).toBeUndefined();
  });
});
