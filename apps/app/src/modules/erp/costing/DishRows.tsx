import type { DishCost } from '@tamal/api-client';
import { S } from '../../../strings';
import { pesos } from './costing';

interface Props {
  rows: readonly DishCost[];
  view: 'list' | 'table';
  categoryNames: ReadonlyMap<string, string>;
  onOpen: (dish: DishCost) => void;
}

/** What marks a dish that needs attention: always words, never only a colour. */
export function CostChips({ dish }: { dish: DishCost }) {
  const T = S.dishCosts;
  return (
    <>
      {dish.over_target && (
        <span className="chip chip-warn">{T.overTargetBy(dish.target_food_cost_pct)}</span>
      )}
      {dish.confidence !== 'confirmed' && (
        <span className={dish.confidence === 'missing' ? 'chip chip-neutral' : 'chip chip-warn'}>
          {T.confidence[dish.confidence]}
        </span>
      )}
    </>
  );
}

const money = (value: number | null | undefined) =>
  value === null || value === undefined ? S.dishCosts.noCost : pesos(value);
const pct = (value: string | null | undefined) =>
  value === null || value === undefined ? S.dishCosts.none : `${value} %`;

/** The dishes as a list of buttons (phone first) or as a spreadsheet-like table. */
export function DishRows({ rows, view, categoryNames, onOpen }: Props) {
  const T = S.dishCosts;
  if (view === 'list') {
    return (
      <ul className="costing-list" aria-label={T.listLabel}>
        {rows.map((d) => (
          <li key={d.menu_item_id} className="costing-item" data-over={d.over_target}>
            <button
              type="button"
              className="costing-open"
              data-dish={d.menu_item_id}
              onClick={() => {
                onOpen(d);
              }}
            >
              <span className="costing-name">{d.name}</span>
              <span className="costing-chips">
                <CostChips dish={d} />
              </span>
              <dl className="costing-figures">
                <div>
                  <dt>{T.priceWord}</dt>
                  <dd>{pesos(d.price)}</dd>
                </div>
                <div>
                  <dt>{T.costWord}</dt>
                  <dd>{money(d.cost)}</dd>
                </div>
                <div>
                  <dt>{T.colPct}</dt>
                  <dd>{pct(d.food_cost_pct)}</dd>
                </div>
                <div>
                  <dt>{T.marginWord}</dt>
                  <dd>{money(d.margin)}</dd>
                </div>
              </dl>
            </button>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="costing-scroll" tabIndex={0} role="region" aria-label={T.tableLabel}>
      <table className="costing-table">
        <thead>
          <tr>
            <th scope="col">{T.colDish}</th>
            <th scope="col">{T.colCategory}</th>
            <th scope="col" className="num">
              {T.colPrice}
            </th>
            <th scope="col" className="num">
              {T.colPriceNet}
            </th>
            <th scope="col" className="num">
              {T.colCost}
            </th>
            <th scope="col" className="num">
              {T.colPct}
            </th>
            <th scope="col" className="num">
              {T.colTarget}
            </th>
            <th scope="col" className="num">
              {T.colMargin}
            </th>
            <th scope="col" className="num">
              {T.colMarginCard}
            </th>
            <th scope="col" className="num">
              {T.colSuggested}
            </th>
            <th scope="col">{T.colStatus}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.menu_item_id} data-over={d.over_target}>
              <th scope="row">
                <button
                  type="button"
                  className="costing-link"
                  data-dish={d.menu_item_id}
                  aria-label={T.open(d.name)}
                  onClick={() => {
                    onOpen(d);
                  }}
                >
                  {d.name}
                </button>
              </th>
              <td>
                {d.category_id === null || d.category_id === undefined
                  ? T.noCategory
                  : (categoryNames.get(d.category_id) ?? T.none)}
              </td>
              <td className="num">{pesos(d.price)}</td>
              <td className="num">{pesos(d.price_net)}</td>
              <td className="num">{money(d.cost)}</td>
              <td className="num">{pct(d.food_cost_pct)}</td>
              <td className="num">{pct(d.target_food_cost_pct)}</td>
              <td className="num">{money(d.margin)}</td>
              <td className="num">
                {d.margin_after_card_fee === null || d.margin_after_card_fee === undefined
                  ? T.none
                  : pesos(d.margin_after_card_fee)}
              </td>
              <td className="num">
                {d.suggested_price === null || d.suggested_price === undefined
                  ? T.none
                  : pesos(d.suggested_price)}
              </td>
              <td>
                <CostChips dish={d} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
