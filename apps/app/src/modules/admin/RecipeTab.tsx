import { type KeyboardEvent, useEffect, useRef } from 'react';
import { type Centavos, centavos, type Ingredient, type TenantSettings } from '@tamal/api-client';
import { S } from '../../strings';
import { Icon } from '../../ui/Icon';
import { Spinner } from '../../ui/Shell';
import { pesos } from '../erp/costing/costing';
import '../erp/costing/costing.css';
import { CostBar, Dot } from '../erp/costing/DishRows';
import { INVENTORY_ES as T } from '../erp/inventory/inventoryStrings';
import '../erp/inventory/inventory.css';
import { Num } from '../erp/inventory/kit';
import {
  big,
  boughtBy,
  finePesos,
  type Line,
  lineCost,
  micro,
  named,
  ONE,
  per,
  shownUnit,
} from '../erp/inventory/rules';
import { cardFee, costPct, ivaOf } from './recipeRules';
import type { DishRecipeState } from './useDishRecipe';

/** The price typed for the dish, in parts. */
export interface Price {
  /** With IVA; null when what is typed is no price. */
  gross: Centavos | null;
  /** The IVA rate of the dish; null: the restaurant's. */
  rate: string | null;
}

function parts({ gross, rate }: Price, settings: TenantSettings) {
  if (gross === null) return null;
  const iva = ivaOf(gross, rate ?? settings.default_tax_rate);
  return { gross, iva, net: gross - iva, fee: cardFee(gross, settings.card_fee_pct) };
}

/** What a kg, L or piece costs, and how much of it is used when it is not all. */
function priceText(recipe: DishRecipeState, ingredient: Ingredient, line?: Line): string {
  const cost = recipe.unitCost(ingredient);
  if (cost === null) return S.menu.recipe.unpriced;
  const text = `${finePesos(cost * per(ingredient.base_unit))} / ${big(ingredient.base_unit)}`;
  const pct = micro(line?.yieldPct ?? ingredient.yield_pct);
  return line === undefined || ingredient.is_prepared === true || pct === 100n * ONE
    ? text
    : `${text} · ${S.menu.recipe.usable(String(Number(pct ?? 0n) / 1e6))}`;
}

/** Cost, profit and their bar, under both tabs: they follow what is typed. */
export function DishSummary({ recipe, price }: { recipe: DishRecipeState; price: Price }) {
  const { live, cost } = recipe;
  if (live === null) return null;
  const R = S.menu.recipe;
  const C = S.dishCosts;
  const p = parts(price, live.settings);
  const each = micro(live.draft.portions) === ONE || cost.k === 'none' ? '' : ` ${R.perPortion}`;
  const color = `var(--palette-${live.settings.chart_colors.dish_cost})`;
  const profit = cost.k === 'cost' && p !== null ? centavos(p.net - cost.cost) : null;
  return (
    <div className="dish-sum" role="group" aria-label={C.summary}>
      {cost.k === 'cost' && p !== null && profit !== null && (
        <CostBar
          color={color}
          dish={{
            price_net: centavos(p.net),
            cost: cost.cost,
            margin: profit,
            food_cost_pct: costPct(cost.cost, p.net),
          }}
        />
      )}
      <dl>
        <div>
          <dt>
            <Dot color={color} />
            {C.colCost}
            {each}
          </dt>
          <dd>
            {cost.k === 'cost' ? pesos(cost.cost) : cost.k === 'none' ? R.none : C.incomplete}
          </dd>
        </div>
        <div>
          <dt>
            <Dot color="var(--profit-soft)" />
            {C.colProfit}
            {each}
          </dt>
          <dd
            className={profit === null ? undefined : profit < 0 ? 'costing-loss' : 'costing-profit'}
          >
            {profit === null ? C.none : pesos(profit)}
          </dd>
        </div>
      </dl>
    </div>
  );
}

/** The tab "Receta": what goes on the plate, how many portions come out and the price in parts. */
export function RecipeTab({
  recipe,
  price,
  shown,
  onCreate,
}: {
  recipe: DishRecipeState;
  price: Price;
  /** It is the tab in view: an error takes the focus only then. */
  shown: boolean;
  /** Something that is not an ingredient yet: make it. */
  onCreate: (start: { name: string; unit: 'kg' | 'L' | 'pza' }) => void;
}) {
  const { live, errors, written } = recipe;
  const R = S.menu.recipe;
  const box = useRef<HTMLFieldSetElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const { ask, asked, add } = recipe;
  useEffect(() => {
    if (ask === null) return;
    if (ask === 'search') search.current?.focus();
    else box.current?.querySelector<HTMLElement>(`[data-qty="${ask}"]`)?.focus();
    asked();
  }, [ask, asked]);
  useEffect(() => {
    if (shown) box.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors, shown]);

  if (live === null) {
    return recipe.failed ? (
      <div className="stack">
        <p className="notice notice-error" role="alert">
          {R.loadError}
        </p>
        <button type="button" className="btn btn-outline" onClick={recipe.retry}>
          {S.menu.retry}
        </button>
      </div>
    ) : (
      <p className="hint costing-loading" role="status">
        <Spinner /> {R.loading}
      </p>
    );
  }
  const { draft, prices } = live;
  const setLines = (lines: Line[]) => {
    recipe.setDraft({ ...draft, lines });
  };
  const create = () => {
    const { name, unit } = written;
    onCreate({
      name: name.charAt(0).toUpperCase() + name.slice(1),
      unit: unit === 'L' || unit === 'ml' ? 'L' : unit === 'pza' ? 'pza' : 'kg',
    });
  };
  const options = written.name === '' ? [] : written.options.slice(0, 6);
  const same = named(written.options, written.name) !== undefined;
  /** Enter goes on: what is searched, how much of it, and the search again. */
  const onEnter = (go: () => void) => (e: KeyboardEvent) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    go();
  };
  const toSearch = onEnter(() => search.current?.focus());
  const p = parts(price, live.settings);
  const profit = recipe.cost.k === 'cost' && p !== null ? p.net - recipe.cost.cost : null;
  return (
    <fieldset ref={box} className="inventory dish-recipe" disabled={!recipe.canWrite}>
      {recipe.canWrite && (
        <div className="field">
          <label htmlFor="dish-recipe-search">{R.search}</label>
          <input
            id="dish-recipe-search"
            ref={search}
            type="search"
            autoComplete="off"
            autoCapitalize="none"
            enterKeyHint="next"
            value={recipe.text}
            aria-invalid={errors.search !== null}
            aria-describedby={errors.search === null ? undefined : 'dish-recipe-search-error'}
            onChange={(e) => {
              recipe.setText(e.target.value);
            }}
            onKeyDown={onEnter(() => {
              const first = written.exact ?? options[0];
              if (first !== undefined) add(first);
              else if (written.name !== '') create();
            })}
          />
          {errors.search !== null && (
            <span id="dish-recipe-search-error" className="field-error">
              {errors.search}
            </span>
          )}
          <span className="sr-only" role="status">
            {written.name === '' ? '' : T.a11y.resultados(written.options.length)}
          </span>
          {written.name !== '' && (
            <ul className="inv-options">
              {options.map((i) => (
                <li key={i.id}>
                  <button
                    type="button"
                    onClick={() => {
                      add(i);
                    }}
                  >
                    <span>{i.name}</span>
                    <small>
                      {draft.lines.some((l) => l.ingredient.id === i.id)
                        ? R.already
                        : priceText(recipe, i)}
                    </small>
                  </button>
                </li>
              ))}
              {!same && (
                <li>
                  <button type="button" className="inv-create" onClick={create}>
                    {T.receta.crear(written.name)}
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
      )}
      {draft.lines.length > 0 && (
        <ul className="dish-lines" aria-label={T.a11y.listaIngredientes}>
          {draft.lines.map((l, n) => {
            const { ingredient: i } = l;
            const unit = shownUnit(l.unit);
            const units = [...new Set([...boughtBy(i), unit])];
            const cost = lineCost(l, recipe.unitCost);
            const put = (next: Partial<Line>) => {
              setLines(draft.lines.map((x) => (x === l ? { ...l, ...next } : x)));
            };
            const badQty = errors.qty.includes(n);
            const badPrice = errors.price.includes(i.id);
            const errorId = `dish-line-${String(n)}`;
            const toPrice = i.current_cost == null && i.is_prepared !== true;
            return (
              <li key={`${i.id}#${String(n)}`}>
                <b>{i.name}</b>
                {recipe.canWrite && (
                  <button
                    type="button"
                    className="inv-x"
                    aria-label={T.a11y.quitarIngrediente(i.name)}
                    onClick={() => {
                      setLines(draft.lines.filter((x) => x !== l));
                      search.current?.focus();
                    }}
                  >
                    <Icon name="close" />
                  </button>
                )}
                <span className="dish-qty">
                  <Num
                    data-qty={i.id}
                    enterKeyHint="next"
                    label={R.qtyOf(i.name)}
                    value={l.qty}
                    invalid={badQty}
                    aria-describedby={badQty ? `${errorId}-qty` : undefined}
                    onValue={(qty) => {
                      put({ qty });
                    }}
                    onKeyDown={toSearch}
                  />
                  {units.length === 1 ? (
                    <span>{unit}</span>
                  ) : (
                    <select
                      aria-label={R.unitOf(i.name)}
                      value={unit}
                      onChange={(e) => {
                        put({ unit: e.target.value });
                      }}
                    >
                      {units.map((u) => (
                        <option key={u}>{u}</option>
                      ))}
                    </select>
                  )}
                </span>
                {toPrice ? (
                  <span className="dish-qty is-price">
                    <span>$</span>
                    <Num
                      places={2}
                      label={R.priceOf(i.name, big(i.base_unit))}
                      placeholder={R.price}
                      value={prices[i.id] ?? ''}
                      invalid={badPrice}
                      aria-describedby={badPrice ? `${errorId}-price` : undefined}
                      onValue={(typed) => {
                        recipe.setPrice(i.id, typed);
                      }}
                      onKeyDown={toSearch}
                    />
                    <span>/ {big(i.base_unit)}</span>
                  </span>
                ) : (
                  <small>{priceText(recipe, i, l)}</small>
                )}
                <strong>
                  {cost === null || l.qty === '' ? S.dishCosts.none : finePesos(cost)}
                </strong>
                {badQty && (
                  <span id={`${errorId}-qty`} className="field-error">
                    {T.errores.cantidad}
                  </span>
                )}
                {badPrice && (
                  <span id={`${errorId}-price`} className="field-error">
                    {T.errores.costo}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="dish-portions">
        <label htmlFor="dish-portions">{R.portions}</label>
        <Num
          id="dish-portions"
          label={R.portions}
          value={draft.portions}
          invalid={errors.portions}
          aria-describedby={errors.portions ? 'dish-portions-error' : undefined}
          onValue={(portions) => {
            recipe.setDraft({ ...draft, portions });
          }}
          onKeyDown={toSearch}
        />
        {errors.portions && (
          <span id="dish-portions-error" className="field-error">
            {R.portionsError}
          </span>
        )}
      </div>
      {p !== null && (
        <section aria-label={R.price}>
          <h3>{R.price}</h3>
          <dl className="dish-price">
            <div>
              <dt>{S.dishCosts.colPrice}</dt>
              <dd>{pesos(p.gross)}</dd>
            </div>
            <div>
              <dt>{S.menu.tax}</dt>
              <dd>{pesos(-p.iva)}</dd>
            </div>
            <div>
              <dt>{S.dishCosts.colPriceNet}</dt>
              <dd>{pesos(p.net)}</dd>
            </div>
            {profit !== null && (
              <div>
                <dt>{R.withCard}</dt>
                <dd>{pesos(profit - p.fee)}</dd>
              </div>
            )}
          </dl>
        </section>
      )}
    </fieldset>
  );
}
