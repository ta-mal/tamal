import { describe, expect, it } from 'vitest';
import { decimal, type Ingredient, type Recipe } from '@tamal/api-client';
import cases from '../../../../../fixtures/recipe_costs.json';
import { micro, newLine, toBase, wire } from '../erp/inventory/rules';
import {
  cardFee,
  costPct,
  type Draft,
  draftOf,
  ivaOf,
  mergeDraft,
  picture,
  portionCost,
  unitCosts,
} from './recipeRules';

type Case = Omit<(typeof cases)[number], 'ingredients'> & {
  ingredients: {
    key: string;
    base_unit: string;
    unit_cost: string | null;
    yield_pct: string;
    pack?: string[];
  }[];
};

const row = (x: Partial<Ingredient> & { id: string }): Ingredient =>
  ({ name: x.id, base_unit: 'g', yield_pct: '100', version: 1, ...x }) as Ingredient;

/** The case as the API lists it, and what the panel shows of its dish. */
function live(c: Case) {
  const all = new Map<string, Ingredient>();
  for (const x of c.ingredients)
    all.set(
      x.key,
      row({
        id: x.key,
        base_unit: x.base_unit as Ingredient['base_unit'],
        yield_pct: decimal(x.yield_pct),
        current_cost: x.unit_cost === null ? null : decimal(x.unit_cost),
        purchase_units:
          x.pack === undefined
            ? []
            : [{ name: x.pack[0] ?? '', qty_base: decimal(x.pack[1] ?? '') }],
      }),
    );
  const recipe = (id: string, made: string, lines: string[][]): Recipe =>
    ({
      target_id: id,
      yield_qty: decimal(made),
      lines: lines.map(([key = '', qty = '', unit = '']) => {
        const of = all.get(key);
        if (of === undefined) throw new Error(key);
        return {
          ingredient_id: key,
          qty: decimal(qty),
          unit,
          qty_base: wire(toBase(of, qty, unit) ?? 0n),
        };
      }),
    }) as unknown as Recipe;
  const recipes: Recipe[] = [];
  for (const p of c.preparations as {
    key: string;
    base_unit: string;
    yield_pct: string;
    makes: string;
    lines: string[][];
  }[]) {
    recipes.push(recipe(p.key, p.makes, p.lines));
    all.set(
      p.key,
      row({
        id: p.key,
        base_unit: p.base_unit as Ingredient['base_unit'],
        yield_pct: decimal(p.yield_pct),
        is_prepared: true,
      }),
    );
  }
  const draft = draftOf(recipe('dish', c.dish.portions, c.dish.lines), all);
  const found = portionCost(draft, unitCosts(recipes, all, {}));
  const cost = found.k === 'cost' ? found.cost : null;
  const net = c.dish.price - ivaOf(c.dish.price, c.dish.tax_rate);
  const margin = cost === null ? null : net - cost;
  return {
    cost,
    price_net: net,
    margin,
    margin_after_card_fee:
      margin === null ? null : margin - cardFee(c.dish.price, c.served.card_fee_pct),
    card_fee_pct: c.served.card_fee_pct,
  };
}

describe('the cost while it is typed is the one the server gives', () => {
  it.each((cases as Case[]).map((c) => [c.name, c] as const))('%s', (_, c) => {
    expect(live(c)).toEqual(c.served);
  });
});

const meat = row({ id: 'meat', current_cost: decimal('0.1') });
const herb = row({ id: 'herb', current_cost: null });
const salt = row({ id: 'salt', current_cost: decimal('0.02') });
const draft = (lines: [Ingredient, string][], portions = '1'): Draft => ({
  lines: lines.map(([i, qty]) => newLine(i, qty, null)),
  portions,
});

describe('a cost with something missing', () => {
  const none = unitCosts([], new Map(), {});
  it('is not shown by halves', () => {
    expect(portionCost(draft([]), none)).toEqual({ k: 'none' });
    expect(
      portionCost(
        draft([
          [meat, '10'],
          [herb, '1'],
        ]),
        none,
      ),
    ).toEqual({ k: 'missing' });
    expect(portionCost(draft([[meat, '']]), none)).toEqual({ k: 'missing' });
    expect(portionCost(draft([[meat, '10']], '0'), none)).toEqual({ k: 'missing' });
  });
  it('is complete once the price is typed, also inside a preparation', () => {
    const sauce = row({ id: 'sauce', is_prepared: true });
    const all = new Map([meat, herb, sauce].map((i) => [i.id, i]));
    const recipes = [
      {
        target_id: 'sauce',
        yield_qty: '100',
        lines: [{ ingredient_id: 'herb', qty_base: '50' }],
      },
    ] as unknown as Recipe[];
    const d = draft([
      [herb, '10'],
      [sauce, '10'],
    ]);
    expect(portionCost(d, unitCosts(recipes, all, {}))).toEqual({ k: 'missing' });
    // $200 per kg: 10 g are $2 and the 5 g inside the sauce, $1
    expect(portionCost(d, unitCosts(recipes, all, { herb: '200' }))).toEqual({
      k: 'cost',
      cost: 300,
    });
  });
});

describe('a recipe someone else saved meanwhile', () => {
  const base = draft([
    [meat, '10'],
    [salt, '1'],
  ]);
  it('keeps what was typed and takes the rest', () => {
    const now = draft(
      [
        [meat, '12'],
        [salt, '2'],
        [herb, '3'],
      ],
      '4',
    );
    const typed = draft([
      [meat, '15'],
      [salt, '1'],
    ]);
    expect(picture(mergeDraft(base, now, typed))).toBe(
      picture(
        draft(
          [
            [meat, '15'],
            [salt, '2'],
            [herb, '3'],
          ],
          '4',
        ),
      ),
    );
  });
  it('does not bring back what was removed, on either side', () => {
    expect(
      picture(
        mergeDraft(
          base,
          draft([
            [meat, '10'],
            [salt, '2'],
          ]),
          draft([[meat, '10']]),
        ),
      ),
    ).toBe(picture(draft([[meat, '10']])));
    expect(picture(mergeDraft(base, draft([[salt, '1']]), base))).toBe(
      picture(draft([[salt, '1']])),
    );
  });
  it('is the same with two lines of one ingredient given in the other order', () => {
    expect(
      picture(
        draft([
          [meat, '10'],
          [meat, '5'],
        ]),
      ),
    ).toBe(
      picture(
        draft([
          [meat, '5'],
          [meat, '10'],
        ]),
      ),
    );
    expect(picture(draft([[meat, '10']]))).not.toBe(
      picture(
        draft([
          [meat, '10'],
          [meat, '10'],
        ]),
      ),
    );
  });
  it('is the same recipe in another order or written "10.0"', () => {
    expect(
      picture(
        draft([
          [salt, '1'],
          [meat, '10.0'],
        ]),
      ),
    ).toBe(picture(base));
  });
});

it('the cost as a part of the price has no float in it', () => {
  expect(costPct(400, 1293)).toBe('30.9358');
  expect(costPct(1, 0)).toBeNull();
  expect(micro(costPct(1723, 1723))).toBe(100_000_000n);
});
