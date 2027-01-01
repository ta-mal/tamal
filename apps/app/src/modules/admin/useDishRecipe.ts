import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type Centavos,
  type Ingredient,
  isApiError,
  type Recipe,
  type TenantSettings,
} from '@tamal/api-client';
import { S } from '../../strings';
import { pesos } from '../erp/costing/costing';
import { INVENTORY_ES as T } from '../erp/inventory/inventoryStrings';
import type { InventoryAccess } from '../erp/inventory/kit';
import {
  bigCost,
  contains,
  micro,
  newLine,
  readLine,
  shownUnit,
  toBase,
  wire,
  wireUnit,
} from '../erp/inventory/rules';
import {
  type Costs,
  costsOf,
  type Draft,
  draftOf,
  mergeDraft,
  picture,
  type PortionCost,
  type Prices,
  typedPrice,
} from './recipeRules';
import { noAnswer } from './menuForm';
import type { Stored } from './stored';

/** What the server has, and what is typed over it. */
interface Live {
  ingredients: readonly Ingredient[];
  recipes: readonly Recipe[];
  settings: TenantSettings;
  /** What the API says the dish costs with the recipe as it was opened. */
  served: Centavos | null;
  /** The recipe `draft` started from. */
  base: Draft;
  draft: Draft;
  prices: Prices;
}

export interface RecipeErrors {
  /** Lines with no quantity, by index. */
  qty: readonly number[];
  /** Ingredients whose typed price is not one. */
  price: readonly string[];
  portions: boolean;
  /** What to say under the search. */
  search: string | null;
}
const FINE_AS_IS: RecipeErrors = { qty: [], price: [], portions: false, search: null };

const byId = (all: readonly Ingredient[]) => new Map(all.map((i) => [i.id, i]));
const recipeOf = (recipes: readonly Recipe[], dishId: string | null) =>
  recipes.find((r) => r.target_kind === 'menu_item' && r.target_id === dishId) ?? null;
/** The prices to save: only of what is still in the recipe. */
const pricesOf = ({ draft, prices }: Live) =>
  [...new Set(draft.lines.map((l) => l.ingredient))].flatMap((ingredient) => {
    const cost = typedPrice(ingredient, prices);
    return cost === null ? [] : [{ ingredient, cost }];
  });
const rewrites = (live: Live): boolean => picture(live.draft) !== picture(live.base);
const isPending = (live: Live | null): boolean =>
  live !== null && (rewrites(live) || pricesOf(live).length > 0);
const costsFor = (live: Live): Costs =>
  costsOf(
    live.recipes,
    byId(live.ingredients),
    // the only ones that are saved: a salsa may have the same ingredient
    Object.fromEntries(pricesOf(live).map(({ ingredient: { id } }) => [id, live.prices[id] ?? ''])),
  );
/** The lines the API takes no recipe with, also when they were saved before; null when none. */
const refused = ({ draft }: Live): string | null =>
  draft.lines
    .flatMap(({ ingredient: i, unit }) =>
      i.is_active === false
        ? [S.menu.recipe.archivedLine(i.name)]
        : toBase(i, '1', unit) === null
          ? [S.menu.recipe.unitGone(i.name, shownUnit(unit))]
          : [],
    )
    .join(' ') || null;
/** What one portion will cost once saved: none that cannot be saved. */
const costOf = (live: Live, costs = costsFor(live)): PortionCost =>
  rewrites(live) && refused(live) !== null ? { k: 'missing' } : costs.portion(live.draft);

/**
 * The recipe of the dish of `DishPanel`: read when the panel opens, typed over, and saved after
 * the dish. Without `costing.read` nothing is asked for, so no cost reaches the browser (#2066).
 */
export function useDishRecipe(
  access: InventoryAccess | null,
  dishId: string | null,
  place: string,
  stored: RefObject<Stored>,
) {
  const sees = access?.canSeeCosts === true;
  const [live, setLive] = useState<Live | null>(null);
  /** The same, for what runs after a request: the render it started in is old by then. */
  const latest = useRef<Live | null>(null);
  const put = useCallback((next: Live) => {
    latest.current = next;
    setLive(next);
  }, []);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState('');
  const [errors, setErrors] = useState(FINE_AS_IS);
  const [ask, setAsk] = useState<string | null>(null);
  /** What went out with no answer: it may be stored. */
  const [sent, setSent] = useState<{ recipe: string } | { price: string; name: string } | null>(
    null,
  );
  /** Every price this panel sent for each ingredient: finding one there is not somebody else's. */
  const mine = useRef<Record<string, string[]>>({});
  const [opened] = useState({ dishId, place });
  const [attempt, setAttempt] = useState(0);
  const api = access?.api;

  const read = useCallback(async () => {
    if (api === undefined) throw new Error('no access');
    const [ingredients, recipes] = await Promise.all([
      // the archived ones too: a saved recipe may still carry one
      api.listAll('listIngredients', { query: { include_inactive: true } }),
      api.listAll('listRecipes'),
    ]);
    return { ingredients, recipes };
  }, [api]);

  useEffect(() => {
    if (!sees || api === undefined) return undefined;
    const run = { stopped: false };
    setFailed(false);
    void (async () => {
      try {
        const [lists, settings, served] = await Promise.all([
          read(),
          api.call('getSettings'),
          opened.dishId === null || opened.place === ''
            ? null
            : api
                .call('getDishCost', {
                  path: { menuItemId: opened.dishId },
                  query: { location_id: opened.place },
                })
                .then(
                  (d) => d.cost ?? null,
                  () => null, // not sold at that location: the recipe says it
                ),
        ]);
        if (run.stopped) return;
        const base = draftOf(recipeOf(lists.recipes, opened.dishId), byId(lists.ingredients));
        put({ ...lists, settings, served, base, draft: base, prices: {} });
      } catch {
        if (!run.stopped) setFailed(true);
      }
    })();
    return () => {
      run.stopped = true;
    };
  }, [api, sees, read, opened, put, attempt]);

  const change = (next: Partial<Pick<Live, 'draft' | 'prices'>>) => {
    if (latest.current === null) return;
    put({ ...latest.current, ...next });
    setErrors(FINE_AS_IS);
  };

  /**
   * Reads the recipe and the prices again, and what of this panel's is there goes to `stored`.
   * Gives what to say when it is not what was on the screen: someone else changed something this
   * would write over, or the cost; what is typed stays and the rest is up to date. Throws when it
   * cannot read, or when `also` fails: nothing is taken in then, so the next try says it.
   */
  async function reread(id: string | null, also: Promise<unknown> | null): Promise<string | null> {
    const [lists] = await Promise.all([read(), also]);
    const was = latest.current;
    if (was === null) return null;
    const before = costOf(was);
    const all = byId(lists.ingredients);
    const now = draftOf(recipeOf(lists.recipes, id), all);
    const [nowText, baseText, mineText] = [picture(now), picture(was.base), picture(was.draft)];
    const moved = nowText !== baseText;
    const isSent = moved && sent !== null && 'recipe' in sent && nowText === sent.recipe;
    if (moved) stored.current.recipe = isSent;
    let told: string | null = null;
    let { draft } = was;
    if (moved && !isSent && nowText !== mineText) {
      draft = mergeDraft(was.base, now, draft);
      if (mineText !== baseText || sent !== null) told = S.menu.recipe.changed;
    }
    const prices: Record<string, string> = { ...was.prices };
    const typed = new Map(pricesOf(was).map((p) => [p.ingredient.id, p.cost]));
    /** The ingredients that show no price here: one that was cleared, or never had it. */
    const unpriced = new Set(
      draft.lines.flatMap((l) => (l.ingredient.current_cost == null ? [l.ingredient.id] : [])),
    );
    for (const id of new Set([...typed.keys(), ...Object.keys(mine.current)])) {
      const fresh = all.get(id);
      if (fresh?.current_cost == null) continue;
      const now = bigCost(fresh.current_cost, fresh.base_unit);
      const own = (mine.current[id] ?? []).some((c) => micro(c) === micro(fresh.current_cost));
      if (own) stored.current.prices[id] = { name: fresh.name, price: now };
      else Reflect.deleteProperty(stored.current.prices, id);
      const cost = typed.get(id);
      if (cost === undefined && !unpriced.has(id)) continue; // not typed over
      if (own && cost !== undefined && micro(cost) !== micro(fresh.current_cost)) {
        // corrected after it went out: here it is still to be priced, from the new version
        all.set(id, { ...fresh, current_cost: null });
        continue;
      }
      if (cost === undefined && own) {
        // cleared after it went out: a price cannot be taken away, so it is said (`stored`)
        told = S.menu.recipe.review;
      } else if (micro(cost) !== micro(fresh.current_cost)) {
        told = S.menu.recipe.priced(fresh.name, now);
      }
      Reflect.deleteProperty(prices, id);
    }
    const lines = draft.lines.map((l) => ({
      ...l,
      ingredient: all.get(l.ingredient.id) ?? l.ingredient,
    }));
    // the served cost was of the recipe and the prices it was opened with
    const next: Live = {
      ...was,
      recipes: lists.recipes,
      ingredients: [...all.values()],
      served: null,
      base: now,
      draft: { ...draft, lines },
      prices,
    };
    put(next);
    setSent(null);
    if (rewrites(next)) told = refused(next) ?? told;
    const after = costOf(next);
    if (told === null && JSON.stringify(after) !== JSON.stringify(before))
      told = S.menu.recipe.costChanged(after.k === 'cost' ? pesos(after.cost) : null);
    return told;
  }

  /** Saves the prices typed and then the recipe. Null when all of it went in; else what to say. */
  async function write(id: string): Promise<string | null> {
    if (api === undefined) return null;
    const R = S.menu.recipe;
    const why = (error: unknown) =>
      isApiError(error) && !error.unreachable ? error.messageEs : S.menu.saveError;
    const alsoRecipe = latest.current !== null && rewrites(latest.current);
    // shortcut: a price put by someone else between the read before this and here is replaced: the
    // API does not move an ingredient's version for a change of price alone.
    for (const { ingredient, cost } of latest.current === null ? [] : pricesOf(latest.current)) {
      mine.current[ingredient.id] = [...(mine.current[ingredient.id] ?? []), cost];
      try {
        const saved = await api.call('updateIngredient', {
          path: { id: ingredient.id },
          body: { unit_cost: cost, version: ingredient.version },
        });
        stored.current.prices[ingredient.id] = {
          name: ingredient.name,
          price: bigCost(cost, ingredient.base_unit),
        };
        const was = latest.current;
        if (was === null) return null;
        const own = (i: Ingredient) => (i.id === saved.id ? saved : i);
        put({
          ...was,
          served: null,
          ingredients: was.ingredients.map(own),
          draft: {
            ...was.draft,
            lines: was.draft.lines.map((l) => ({ ...l, ingredient: own(l.ingredient) })),
          },
        });
      } catch (error) {
        if (!noAnswer(error)) return R.priceFailed(ingredient.name, why(error), alsoRecipe);
        setSent({ price: ingredient.id, name: ingredient.name });
        return R.priceNoAnswer(ingredient.name, alsoRecipe);
      }
    }
    const was = latest.current;
    if (was === null || !rewrites(was)) return null;
    try {
      const saved = await api.call('upsertRecipe', {
        body: {
          target_kind: 'menu_item',
          target_id: id,
          // the one `was.base` was read from: another one by now is refused (#2231)
          recipe_version: recipeOf(was.recipes, id)?.recipe_version ?? 0,
          yield_qty: wire(micro(was.draft.portions) ?? 0n),
          status: 'confirmed',
          lines: was.draft.lines.map((l) => ({
            ingredient_id: l.ingredient.id,
            qty: wire(micro(l.qty) ?? 0n),
            unit: wireUnit(l.unit),
            yield_override_pct: l.yieldPct,
          })),
        },
      });
      stored.current.recipe = true;
      // the next save from this panel is over what this one made
      const recipes = [...was.recipes.filter((r) => r !== recipeOf(was.recipes, id)), saved];
      put({ ...was, recipes, served: null, base: was.draft });
      return null;
    } catch (error) {
      if (isApiError(error) && error.code === 'version_conflict') {
        // theirs is taken in now, so saving again writes over what is on the screen
        const told = await reread(id, null).catch(() => null);
        return told ?? R.failed(why(error));
      }
      if (!noAnswer(error)) return R.failed(why(error));
      setSent({ recipe: picture(was.draft) });
      return R.noAnswer;
    }
  }

  /** What stops it from being saved, said in its place; false when something does. */
  function check(): boolean {
    if (live === null) return true;
    const { draft, prices } = live;
    const found: RecipeErrors = {
      qty: draft.lines.flatMap((l, n) => ((micro(l.qty) ?? 0n) === 0n ? [n] : [])),
      price: draft.lines.flatMap(({ ingredient: i }) =>
        i.current_cost == null && (prices[i.id] ?? '') !== '' && typedPrice(i, prices) === null
          ? [i.id]
          : [],
      ),
      portions: draft.lines.length > 0 && (micro(draft.portions) ?? 0n) === 0n,
      search:
        text.trim() !== ''
          ? T.errores.insumo
          : draft.lines.length === 0 && live.base.lines.length > 0
            ? T.errores.recetaVacia // the API keeps no recipe without ingredients
            : null,
    };
    const ok =
      found.qty.length + found.price.length === 0 && !found.portions && found.search === null;
    if (!ok) setErrors(found);
    return ok;
  }

  const costs = useMemo(
    () => (live === null ? costsOf([], new Map(), {}) : costsFor(live)),
    [live],
  );
  const pool = useMemo(() => {
    const of = new Map((live?.recipes ?? []).map((r) => [r.target_id, r]));
    return (live?.ingredients ?? []).filter(
      (i) => i.is_active !== false && (dishId === null || !contains(of, i.id, dishId)),
    );
  }, [live?.recipes, live?.ingredients, dishId]);

  const pending = isPending(live);
  let cost: PortionCost = { k: 'none' };
  if (live !== null) {
    cost =
      !pending && live.served !== null ? { k: 'cost', cost: live.served } : costOf(live, costs);
  }
  return {
    sees,
    canWrite: access?.canWrite === true,
    /** Null while it is read, or when it could not be. */
    live,
    failed,
    retry: () => {
      setAttempt((n) => n + 1);
    },
    text,
    setText: (next: string) => {
      setText(next);
      setErrors(FINE_AS_IS);
    },
    written: readLine(text, pool),
    errors,
    unitCost: costs.unit,
    cost,
    /** Something typed is not saved. */
    pending,
    dirty: pending || text.trim() !== '',
    /** The same as `pending`, right now: for what runs after a request. */
    left: () => isPending(latest.current),
    /** What went out with no answer, in words; null when nothing is in doubt. */
    doubt:
      sent === null
        ? null
        : 'recipe' in sent
          ? S.menu.recipe.theRecipe
          : S.menu.recipe.thePrice(sent.name),
    /** A price that is stored shows as not typed. */
    cleared:
      live?.draft.lines.some(
        ({ ingredient: i }) =>
          i.current_cost == null &&
          stored.current.prices[i.id] !== undefined &&
          typedPrice(i, live.prices) === null,
      ) === true,
    /** Why the recipe typed cannot be saved; null when it can. */
    refused: live !== null && rewrites(live) ? refused(live) : null,
    /** The ingredients in it. */
    used: () => new Set(latest.current?.draft.lines.map((l) => l.ingredient.id)),
    setDraft: (draft: Draft) => {
      change({ draft });
    },
    setPrice: (id: string, pesos: string) => {
      if (latest.current !== null) change({ prices: { ...latest.current.prices, [id]: pesos } });
    },
    /** Into the recipe, with the quantity written before its name; it goes first. One just made
     * joins the list too. */
    add: (ingredient: Ingredient) => {
      const was = latest.current;
      if (was === null) return;
      if (was.draft.lines.some((l) => l.ingredient.id === ingredient.id)) {
        setErrors({ ...FINE_AS_IS, search: T.errores.ingredienteRepetido(ingredient.name) });
        return;
      }
      const written = readLine(text, []);
      const line = newLine(ingredient, written.qty, written.unit);
      setText('');
      setErrors(FINE_AS_IS);
      put({
        ...was,
        ingredients: was.ingredients.some((i) => i.id === ingredient.id)
          ? was.ingredients
          : [...was.ingredients, ingredient],
        draft: { ...was.draft, lines: [line, ...was.draft.lines] },
      });
      setAsk(line.qty === '' ? ingredient.id : 'search');
    },
    /** Where the focus goes next: a line's quantity, by its ingredient, or the search. */
    ask,
    asked: () => {
      setAsk(null);
    },
    /** The list of ingredients again: one was made, or may have been. */
    refresh: () => {
      void read().then(
        ({ ingredients }) => {
          if (latest.current !== null) put({ ...latest.current, ingredients });
        },
        () => undefined, // it stays as it was: saving reads it again
      );
    },
    check,
    reread,
    write,
  };
}
export type DishRecipeState = ReturnType<typeof useDishRecipe>;
