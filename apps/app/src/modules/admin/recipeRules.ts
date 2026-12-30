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
  FINE,
  type Line,
  lineBase,
  micro,
  ONE,
  savedLines,
  shownUnit,
  type UnitCost,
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

/** A Postgres `numeric`: a whole number and how many of its digits are decimals. */
interface Num {
  v: bigint;
  s: number;
}
const TEN = 10n;
const times = (a: Num, b: Num): Num => ({ v: a.v * b.v, s: a.s + b.s });
function plus(a: Num, b: Num): Num {
  const s = Math.max(a.s, b.s);
  return { v: a.v * TEN ** BigInt(s - a.s) + b.v * TEN ** BigInt(s - b.s), s };
}
/** Where a positive number starts, in the groups of four digits that Postgres divides with. */
function head({ v, s }: Num): { weight: number; digit: number } {
  const pad = (4 - (s % 4)) % 4;
  const text = (v * TEN ** BigInt(pad)).toString();
  const groups = Math.ceil(text.length / 4);
  return {
    weight: groups - 1 - (s + pad) / 4,
    digit: v === 0n ? 0 : Number(text.slice(0, text.length - 4 * (groups - 1))),
  };
}
/** Rounded where Postgres rounds a division (`select_div_scale`): half a centavo may hang on it. */
function over(a: Num, b: Num): Num {
  const [x, y] = [head(a), head(b)];
  const weight = (a.v === 0n ? 0 : x.weight) - y.weight - (x.digit <= y.digit ? 1 : 0);
  const s = Math.max(16 - 4 * weight, a.s, b.s);
  return { v: divide(a.v * TEN ** BigInt(s + b.s - a.s), b.v), s };
}

/** `none`: no recipe. `missing`: a price or a quantity is not known, so there is no cost to show. */
export type PortionCost = { k: 'none' } | { k: 'missing' } | { k: 'cost'; cost: Centavos };

export interface Costs {
  /** What one base unit costs today, with the prices typed. */
  unit: UnitCost;
  /** What one portion costs, rounded once. */
  portion: (d: Draft) => PortionCost;
}

/** The sums of `app.recipe_cost`, step by step and in centavos. A preparation comes from its
 * recipe: the server's own figure for it is already rounded. */
export function costsOf(
  recipes: readonly Recipe[],
  all: ReadonlyMap<string, Ingredient>,
  prices: Prices,
): Costs {
  const of = new Map(recipes.map((r) => [r.target_id, r]));
  const known = new Map<string, Num | null>();
  interface Part {
    ingredient: Ingredient | undefined;
    base: bigint;
    pct: string | null | undefined;
  }
  /** A preparation, by base unit. */
  const made = (id: string): Num | null => {
    const done = known.get(id);
    if (done !== undefined) return done;
    known.set(id, null); // one that ended up inside itself costs nothing known
    const recipe = of.get(id);
    const out =
      recipe === undefined
        ? null
        : each(
            recipe.lines.map((l) => ({
              ingredient: all.get(l.ingredient_id),
              base: micro(l.qty_base) ?? 0n,
              pct: l.yield_override_pct,
            })),
            micro(recipe.yield_qty),
          );
    known.set(id, out);
    return out;
  };
  const priceOf = (i: Ingredient) => micro(typedPrice(i, prices) ?? i.current_cost);
  const line = ({ ingredient: i, base, pct }: Part): Num | null => {
    if (i === undefined) return null;
    const qty = { v: base, s: 6 };
    if (i.is_prepared === true) {
      const cost = made(i.id);
      return cost === null ? null : times(qty, cost);
    }
    const price = priceOf(i);
    const used = (micro(pct ?? i.yield_pct) ?? 0n) / 100n; // the column keeps four decimals
    return price === null || used <= 0n
      ? null
      : over({ v: base * price * 10_000n, s: 12 }, { v: used, s: 4 });
  };
  function each(parts: readonly Part[], makes: bigint | null): Num | null {
    let sum: Num = { v: 0n, s: 0 };
    for (const part of parts) {
      const cost = line(part);
      if (cost === null) return null;
      sum = plus(sum, cost);
    }
    return makes === null || makes <= 0n ? null : over(sum, { v: makes, s: 6 });
  }
  return {
    unit: (i) => {
      if (i.is_prepared !== true) {
        const price = priceOf(i);
        return price === null ? null : price * ONE;
      }
      const cost = made(i.id);
      return cost === null ? null : divide(cost.v * (FINE / 100n), TEN ** BigInt(cost.s));
    },
    portion: ({ lines, portions }) => {
      if (lines.length === 0) return { k: 'none' };
      const cost = lines.some((l) => (micro(l.qty) ?? 0n) === 0n)
        ? null
        : each(
            lines.map((l) => ({ ingredient: l.ingredient, base: lineBase(l), pct: l.yieldPct })),
            micro(portions),
          );
      return cost === null
        ? { k: 'missing' }
        : { k: 'cost', cost: centavos(Number(divide(cost.v, TEN ** BigInt(cost.s)))) };
    },
  };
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
