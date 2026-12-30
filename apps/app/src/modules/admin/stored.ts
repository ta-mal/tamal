import { S } from '../../strings';
import { type ItemForm, type Mark, markPending, sameForm } from './menuForm';

/**
 * What is known to be in the server of all that a dish's panel sent (#2066). A save is several
 * requests and any of them can fail or lose its answer: what is said of them comes from here.
 */
export interface Stored {
  /** `form` as it was sent; null when the server has something else since. */
  dish: { name: string; form: ItemForm | null; marks: Readonly<Record<string, boolean>> } | null;
  /** By ingredient; `price` as it is shown. */
  prices: Record<string, { name: string; price: string }>;
  recipe: boolean;
}
export const NOTHING: Stored = { dish: null, prices: {}, recipe: false };

export const anyStored = (s: Stored): boolean =>
  s.dish !== null || s.recipe || Object.keys(s.prices).length > 0;

/** What the form says is what was stored. */
export const dishStored = (
  { dish }: Stored,
  form: ItemForm,
  marks: Readonly<Record<string, Mark>>,
): boolean =>
  dish?.form != null &&
  sameForm(dish.form, form) &&
  Object.entries(marks).every(([at, m]) => !markPending(m) || dish.marks[at] === m.available);

const pricesSaid = (s: Stored) =>
  Object.values(s.prices).map((p) => S.menu.recipe.priceSaved(p.name, p.price));

/** `message`, after what is already stored. `same`: the dish typed is the one stored. */
export const withStored = (s: Stored, same: boolean, message: string): string =>
  [
    ...(s.dish !== null && same ? [S.menu.saved(s.dish.name)] : []),
    ...((s.dish !== null && !same) || s.recipe ? [S.menu.sentBefore] : []),
    ...pricesSaid(s),
    message,
  ]
    .filter((x) => x !== '')
    .join(' ');

/** All of it went in: `notice` is of the dish and its recipe; a price is told apart when it is all
 * there was, or when its ingredient is no longer in the recipe (`used`). */
export function allStored(s: Stored, notice: string, used: ReadonlySet<string>): string {
  if (s.dish === null && !s.recipe && anyStored(s)) return pricesSaid(s).join(' ');
  const rest = Object.entries(s.prices).filter(([id]) => !used.has(id));
  return [notice, ...rest.map(([, p]) => S.menu.recipe.priceSaved(p.name, p.price))].join(' ');
}
