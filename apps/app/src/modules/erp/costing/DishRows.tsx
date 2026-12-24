import type { DishCost } from '@tamal/api-client';
import { S } from '../../../strings';
import { marginAgainstGoal, pesos, pesosRound } from './costing';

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
        <span className="chip chip-warn">{T.belowGoal(marginAgainstGoal(dish).goal)}</span>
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
const earned = (value: number | null | undefined) =>
  value === null || value === undefined ? S.dishCosts.none : pesos(value);

/** The menu price and, under it, the one without IVA: what the profit is taken from. */
function Price({ dish }: { dish: DishCost }) {
  return (
    <>
      {pesosRound(dish.price)}
      {dish.price_net > 0 && (
        <span className="costing-net">{S.dishCosts.netPrice(pesos(dish.price_net))}</span>
      )}
    </>
  );
}

/** The margin beside its goal. The sign and the hidden words say the state, not only the colour. */
export function Margin({ dish, withGoal = true }: { dish: DishCost; withGoal?: boolean }) {
  const T = S.dishCosts;
  const { margin, goal } = marginAgainstGoal(dish);
  if (margin === null) return <span className="costing-nodata">{T.noData}</span>;
  return (
    <span className="costing-margin">
      {withGoal && <span className="costing-goal">{T.goal(goal)}</span>}
      <span className="costing-pill" data-over={dish.over_target}>
        <span aria-hidden="true">{dish.over_target ? '▼' : '▲'}</span> {margin}
        <span className="sr-only">, {dish.over_target ? T.below : T.reaches}</span>
      </span>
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

/** The dishes, furthest below their margin goal first: cards on a phone, a lean table elsewhere. */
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
            <Margin dish={d} />
            <dl className="costing-figures">
              <div>
                <dt>{T.priceWord}</dt>
                <dd>
                  <Price dish={d} />
                </dd>
              </div>
              <div>
                <dt>{T.costWord}</dt>
                <dd>{money(d.cost)}</dd>
              </div>
              <div>
                <dt>{T.colProfit}</dt>
                <dd>{earned(d.margin)}</dd>
              </div>
            </dl>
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
              {T.colPrice}
            </th>
            <th scope="col" className="num col-cost">
              {T.colCost}
            </th>
            <th scope="col" className="num">
              {T.colProfit}
            </th>
            <th scope="col" className="num">
              {T.colMargin}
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
              <td className="num">
                <Price dish={d} />
              </td>
              <td className="num col-cost">{money(d.cost)}</td>
              <td className="num">{earned(d.margin)}</td>
              <td className="num">
                <Margin dish={d} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
