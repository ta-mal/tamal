import type { DishCost } from '@tamal/api-client';
import { S } from '../../../strings';
import { barPositions, pct1, pesos, pesosRound } from './costing';

interface Props {
  rows: readonly DishCost[];
  /** Cards (two lines each) on a phone; a six-column table everywhere else. */
  mode: 'table' | 'cards';
  categoryNames: ReadonlyMap<string, string>;
  /** The dish whose detail is open beside the list. */
  selectedId: string | null;
  onOpen: (dish: DishCost) => void;
}

/** What marks a dish that needs attention: always words, never only a colour. */
export function CostChips({ dish }: { dish: DishCost }) {
  const T = S.dishCosts;
  return (
    <>
      {dish.over_target && (
        <span className="chip chip-warn">{T.overTargetBy(pct1(dish.target_food_cost_pct))}</span>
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
const margin = (value: number | null | undefined) =>
  value === null || value === undefined ? S.dishCosts.none : pesosRound(value);

/** "Cóbralo a $125": only a dish over its target, and only when the API has a price for it. */
function Charge({ dish }: { dish: DishCost }) {
  if (!dish.over_target || dish.suggested_price === null || dish.suggested_price === undefined) {
    return null;
  }
  return <span className="costing-do">{S.dishCosts.charge(pesosRound(dish.suggested_price))}</span>;
}

/** The mini bar: the fill is the dish's cost %, the mark is ITS OWN target. Decorative: the figure beside it says it. */
function Bar({ dish }: { dish: DishCost }) {
  if (dish.food_cost_pct === null || dish.food_cost_pct === undefined) {
    return <span className="costing-bar-none">{S.dishCosts.noData}</span>;
  }
  const { fill, mark } = barPositions(dish.food_cost_pct, dish.target_food_cost_pct);
  return (
    <span className="costing-bar" data-over={dish.over_target} aria-hidden="true">
      <span className="costing-bar-fill" style={{ width: `${String(fill)}%` }} />
      <span className="costing-bar-mark" style={{ left: `${String(mark)}%` }} />
    </span>
  );
}

function PctCell({ dish }: { dish: DishCost }) {
  const T = S.dishCosts;
  const has = dish.food_cost_pct !== null && dish.food_cost_pct !== undefined;
  return (
    <span className="costing-pct">
      <span className="costing-pct-line">
        <Bar dish={dish} />
        {has && (
          <span className="costing-pct-fig" data-over={dish.over_target}>
            {pct1(dish.food_cost_pct)}
          </span>
        )}
      </span>
      <span className="costing-obj">{T.target(pct1(dish.target_food_cost_pct))}</span>
    </span>
  );
}

function NameBlock({
  dish,
  categoryNames,
  selectedId,
  onOpen,
}: Pick<Props, 'categoryNames' | 'selectedId' | 'onOpen'> & { dish: DishCost }) {
  const T = S.dishCosts;
  const category =
    dish.category_id === null || dish.category_id === undefined
      ? T.noCategory
      : (categoryNames.get(dish.category_id) ?? T.none);
  return (
    <span className="costing-who">
      <button
        type="button"
        className="costing-link"
        data-dish={dish.menu_item_id}
        aria-current={selectedId === dish.menu_item_id ? 'true' : undefined}
        aria-label={T.open(dish.name)}
        onClick={() => {
          onOpen(dish);
        }}
      >
        <span className="costing-name">{dish.name}</span>
      </button>
      <span className="costing-cat">
        {category}
        {dish.confidence === 'estimated' && (
          <span className="chip chip-warn">{T.confidence.estimated}</span>
        )}
      </span>
    </span>
  );
}

/** The dishes, most over their own target first: cards on a phone, a lean table elsewhere. */
export function DishRows({ rows, mode, categoryNames, selectedId, onOpen }: Props) {
  const T = S.dishCosts;
  if (mode === 'cards') {
    return (
      <ul className="costing-cards" aria-label={T.listLabel}>
        {rows.map((d) => (
          <li key={d.menu_item_id} className="costing-card">
            <NameBlock
              dish={d}
              categoryNames={categoryNames}
              selectedId={selectedId}
              onOpen={onOpen}
            />
            <dl className="costing-figures">
              <div>
                <dt>{T.priceWord}</dt>
                <dd>{pesosRound(d.price)}</dd>
              </div>
              <div>
                <dt>{T.costWord}</dt>
                <dd>{money(d.cost)}</dd>
              </div>
              <div className="costing-figure-pct">
                <dt>{T.colPct}</dt>
                <dd>
                  <PctCell dish={d} />
                </dd>
              </div>
              <div>
                <dt>{T.colMarginShort}</dt>
                <dd>{margin(d.margin)}</dd>
              </div>
            </dl>
            <Charge dish={d} />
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
            <th scope="col" className="num">
              {T.colPriceShort}
            </th>
            <th scope="col" className="num col-cost">
              {T.colCost}
            </th>
            <th scope="col">{T.colPctTarget}</th>
            <th scope="col" className="num">
              {T.colMarginShort}
            </th>
            <th scope="col" className="col-act">
              {T.colAction}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.menu_item_id}>
              <th scope="row">
                <NameBlock
                  dish={d}
                  categoryNames={categoryNames}
                  selectedId={selectedId}
                  onOpen={onOpen}
                />
              </th>
              <td className="num">{pesosRound(d.price)}</td>
              <td className="num col-cost">{money(d.cost)}</td>
              <td>
                <PctCell dish={d} />
              </td>
              <td className="num">{margin(d.margin)}</td>
              <td className="col-act">
                <Charge dish={d} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
