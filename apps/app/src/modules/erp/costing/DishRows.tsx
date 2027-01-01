import type { DishCost } from '@tamal/api-client';
import { S } from '../../../strings';
import { GrowBar } from '../../../ui/GrowBar';
import { pesos, pesosShort, shares, type WithRecipe } from './costing';

interface Props {
  rows: readonly DishCost[];
  /** On a phone the bar goes under the name and the percentages under the figures. */
  phone: boolean;
  recipes: WithRecipe;
  /** The colour the restaurant gave to the cost of a dish. */
  color: string;
  categoryNames: ReadonlyMap<string, string>;
  onOpen: (dish: DishCost) => void;
}

/** The price without IVA in two parts. Nothing for a dish with no percentage. */
export function CostBar({
  dish,
  color,
  words = true,
}: {
  dish: Pick<DishCost, 'price_net' | 'cost' | 'margin' | 'food_cost_pct'>;
  color: string;
  /** Write the percentages on it. Leave them out where they are written beside it. */
  words?: boolean;
}) {
  const parts = shares(dish);
  if (parts === null) return null;
  return (
    <div className={words ? 'costing-bar' : 'costing-bar is-thin'}>
      <GrowBar
        max={dish.price_net}
        parts={[
          { id: 'cost', value: dish.cost ?? 0, color },
          { id: 'profit', value: dish.margin ?? 0, color: 'var(--profit-soft)' },
        ]}
        {...(words ? { label: S.dishCosts.bar(parts.cost, parts.profit) } : {})}
      />
      {words && (
        <span className="costing-bar-words" aria-hidden="true">
          <span>{parts.cost}</span>
          <span>{parts.profit}</span>
        </span>
      )}
    </div>
  );
}

/** What a portion costs; with no cost, the word that says why. */
export function Cost({ dish, hasRecipe }: { dish: DishCost; hasRecipe: boolean }) {
  const T = S.dishCosts;
  if (dish.cost != null) return <>{pesos(dish.cost)}</>;
  return <span className="chip chip-warn">{hasRecipe ? T.incomplete : T.noCost}</span>;
}

export function Profit({ dish }: { dish: DishCost }) {
  if (dish.margin == null) return <>{S.dishCosts.none}</>;
  return (
    <span className={dish.margin < 0 ? 'costing-loss' : 'costing-profit'}>
      {pesos(dish.margin)}
    </span>
  );
}

export const Dot = ({ color }: { color: string }) => (
  <i className="costing-dot" style={{ background: color }} aria-hidden="true" />
);

export function DishRows({ rows, phone, recipes, color, categoryNames, onOpen }: Props) {
  const T = S.dishCosts;
  return (
    <div className="costing-scroll" tabIndex={0} role="region" aria-label={T.tableLabel}>
      <table className="costing-table costing-dishes">
        <thead>
          <tr>
            <th scope="col">{T.colDish}</th>
            {!phone && (
              <th scope="col" className="costing-bar-col">
                <span className="sr-only">{T.colBar}</span>
              </th>
            )}
            <th scope="col" className="num costing-price-col">
              {T.colPrice}
            </th>
            <th scope="col" className="num">
              <Dot color={color} />
              {T.colCost}
            </th>
            <th scope="col" className="num">
              <Dot color="var(--profit-soft)" />
              {T.colProfit}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => {
            const parts = phone ? shares(d) : null;
            return (
              <tr key={d.menu_item_id}>
                <th scope="row">
                  <button
                    type="button"
                    className="costing-link"
                    aria-label={T.open(d.name)}
                    onClick={() => {
                      onOpen(d);
                    }}
                  >
                    <span className="costing-name">{d.name}</span>
                  </button>
                  <span className="costing-cat">
                    {d.category_id == null
                      ? T.noCategory
                      : (categoryNames.get(d.category_id) ?? T.none)}
                    {d.confidence === 'estimated' && (
                      <span className="chip chip-warn">{T.estimated}</span>
                    )}
                  </span>
                  {phone && <CostBar dish={d} color={color} words={false} />}
                </th>
                {!phone && (
                  <td>
                    <CostBar dish={d} color={color} />
                  </td>
                )}
                <td className="num">{pesosShort(d.price)}</td>
                <td className="num">
                  <Cost dish={d} hasRecipe={recipes.has(d.menu_item_id)} />
                  {parts !== null && <small>{parts.cost}</small>}
                </td>
                <td className="num">
                  <Profit dish={d} />
                  {parts !== null && <small>{parts.profit}</small>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
