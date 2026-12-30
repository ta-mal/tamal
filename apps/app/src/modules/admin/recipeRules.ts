import {
  centavos,
  type Centavos,
  type DecimalString,
  type Ingredient,
  type Recipe,
} from '@tamal/api-client';
import {
  baseCost,
  divide,
  fineCents,
  type Line,
  micro,
  ONE,
  perYield,
  recipeCost,
  savedLines,
  shownUnit,
  type UnitCost,
  usedCost,
  wire,
} from '../erp/inventory/rules';

/**
 * The rules of a dish's recipe with no screen in them (#2066). The cost shown while it is typed
 * is the one the server gives after saving (`app.recipe_cost`): nothing is rounded until the end.
 */

export interface Draft {
  lines: Line[];
  /** Portions the recipe makes, as typed. */
  portions: string;
}

/** Pesos per kg, L or piece typed for ingredients that have no price yet, by ingredient. */
export type Prices = Readonly<Record<string, string>>;

export const draftOf = (recipe: Recipe | null, all: ReadonlyMap<string, Ingredient>): Draft => ({
  lines: savedLines(recipe, all),
  portions: recipe === null ? '1' : wire(micro(recipe.yield_qty) ?? ONE),
});

/** Each line with a name of its own: a recipe may carry the same ingredient twice. */
function keyed(lines: readonly Line[]): Map<string, Line> {
  const seen = new Map<string, number>();
  return new Map(
    lines.map((l) => {
      const n = seen.get(l.ingredient.id) ?? 0;
      seen.set(l.ingredient.id, n + 1);
      return [`${l.ingredient.id}#${String(n)}`, l];
    }),
  );
}
const lineText = (l: Line | undefined) =>
  l === undefined
    ? ''
    : JSON.stringify([
        String(micro(l.qty)),
        shownUnit(l.unit),
        l.yieldPct === null ? null : String(micro(l.yieldPct)),
      ]);

/** What it says, whatever the order of its lines: two equal texts are the same recipe. */
export const picture = (d: Draft): string =>
  d.lines.length === 0
    ? ''
    : JSON.stringify([
        // by what they say: the API may give two lines of one ingredient in the other order
        d.lines.map((l) => `${l.ingredient.id} ${lineText(l)}`).sort(),
        String(micro(d.portions)),
      ]);

/** Someone else saved it meanwhile (`base` is now `now`): what was typed stays, and every line
 * not touched is as they left it. */
export function mergeDraft(base: Draft, now: Draft, typed: Draft): Draft {
  const [was, is, mine] = [keyed(base.lines), keyed(now.lines), keyed(typed.lines)];
  const lines: Line[] = [];
  for (const [key, line] of mine) {
    if (lineText(line) !== lineText(was.get(key))) lines.push(line);
    else {
      const theirs = is.get(key);
      if (theirs !== undefined) lines.push(theirs);
    }
  }
  for (const [key, line] of is) if (!mine.has(key) && !was.has(key)) lines.push(line);
  return {
    lines,
    portions: micro(typed.portions) === micro(base.portions) ? now.portions : typed.portions,
  };
}

/** The price typed for an ingredient, if it is one that can be kept. */
export function typedPrice(ingredient: Ingredient, prices: Prices): DecimalString | null {
  const text = prices[ingredient.id] ?? '';
  if (ingredient.current_cost != null || ingredient.is_prepared === true || text === '')
    return null;
  const cost = baseCost(text, ingredient.base_unit);
  return micro(cost) === 0n ? null : cost;
}

/** What one base unit costs today, with the prices typed. A preparation comes from its recipe:
 * the server's own figure for it is already rounded. */
export function unitCosts(
  recipes: readonly Recipe[],
  all: ReadonlyMap<string, Ingredient>,
  prices: Prices,
): UnitCost {
  const of = new Map(recipes.map((r) => [r.target_id, r]));
  const known = new Map<string, bigint | null>();
  const cost: UnitCost = (ingredient) => {
    if (ingredient.is_prepared !== true) {
      const price = micro(typedPrice(ingredient, prices) ?? ingredient.current_cost);
      return price === null ? null : price * ONE;
    }
    const done = known.get(ingredient.id);
    if (done !== undefined) return done;
    known.set(ingredient.id, null); // one that ended up inside itself costs nothing known
    const recipe = of.get(ingredient.id);
    let sum: bigint | null = recipe === undefined ? null : 0n;
    for (const l of recipe?.lines ?? []) {
      const part = all.get(l.ingredient_id);
      const each = part === undefined ? null : cost(part);
      const line =
        part === undefined || each === null
          ? null
          : usedCost(part, l.yield_override_pct, micro(l.qty_base) ?? 0n, each);
      sum = sum === null || line === null ? null : sum + line;
    }
    const out = sum === null ? null : perYield(sum, micro(recipe?.yield_qty));
    known.set(ingredient.id, out);
    return out;
  };
  return cost;
}

/** `none`: no recipe. `missing`: a price or a quantity is not known, so there is no cost to show. */
export type PortionCost = { k: 'none' } | { k: 'missing' } | { k: 'cost'; cost: Centavos };

/** What one portion costs, rounded once. */
export function portionCost(d: Draft, unitCost: UnitCost): PortionCost {
  if (d.lines.length === 0) return { k: 'none' };
  const { cost, missing } = recipeCost(d.lines, unitCost);
  const each = perYield(cost, micro(d.portions));
  if (missing > 0 || each === null || d.lines.some((l) => (micro(l.qty) ?? 0n) === 0n))
    return { k: 'missing' };
  return { k: 'cost', cost: centavos(fineCents(each)) };
}

/** The IVA inside a price, rounded as the server does. */
export function ivaOf(price: number, rate: string): number {
  const r = micro(rate) ?? 0n;
  return Number(divide(BigInt(price) * r, ONE + r));
}

/** The bank's fee on a sale paid by card, and the 16 % IVA it charges on it. */
export const cardFee = (price: number, pct: string): number =>
  Number(divide(BigInt(price) * (micro(pct) ?? 0n) * 116n, 10_000n * ONE));

/** The cost as a part of the price without IVA, as the API writes it: "34.1000". */
export function costPct(cost: number, net: number): DecimalString | null {
  if (net <= 0) return null;
  return wire(divide(BigInt(cost) * 1_000_000n, BigInt(net)) * 100n);
}
