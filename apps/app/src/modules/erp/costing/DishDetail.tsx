import { useCallback, useEffect, useRef } from 'react';
import type { DishCost, DishCostDetail } from '@tamal/api-client';
import { S } from '../../../strings';
import { Spinner } from '../../../ui/Shell';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import {
  costToTarget,
  dateEs,
  fewerZeros,
  marginAgainstGoal,
  pct1,
  pesos,
  pesosRound,
  topComponents,
} from './costing';
import { CostChips, Margin } from './DishRows';
import { PriceHistory } from './PriceHistory';

/** How many ingredients get their price history shown: the ones that weigh most. */
const HISTORY_OF = 3;

/**
 * Where one dish's cost comes from: the summary the API gives, the ingredients with their share
 * of the cost, and the price history of the most expensive ones.
 */
export function DishDetail({
  admin,
  locationId,
  dish,
  onBack,
  side = false,
}: {
  admin: AdminContextValue;
  locationId: string;
  dish: DishCost;
  onBack: () => void;
  /** Open beside the list (laptop): the button closes it instead of going back. */
  side?: boolean;
}) {
  const { api, onExpired } = admin;
  const T = S.dishCosts;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);

  const fetchOne = useCallback(
    (): Promise<DishCostDetail> =>
      api.call('getDishCost', {
        path: { menuItemId: dish.menu_item_id },
        query: { location_id: locationId },
      }),
    [api, dish.menu_item_id, locationId],
  );
  const { data, failed } = useServerData(fetchOne, dish.menu_item_id, onExpired, T.detailError);
  // The list row is shown while the detail loads, so the title never waits.
  const d = data ?? dish;

  return (
    <div className="stack costing-detail">
      <div>
        <button type="button" className="btn btn-outline" onClick={onBack}>
          {side ? T.close : T.back}
        </button>
      </div>
      <h2 className="pane-title" tabIndex={-1} ref={heading}>
        {dish.name}
      </h2>
      <p className="costing-chips">
        <CostChips dish={d} />
      </p>
      {T.confidenceHint[d.confidence] !== '' && (
        <p className="notice" role="status">
          {T.confidenceHint[d.confidence]}
        </p>
      )}
      {d.over_target && d.suggested_price != null && (
        <section className="costing-ways" aria-label={T.waysOut}>
          <p className="costing-ways-title">{T.waysOut}</p>
          <p>
            <strong className="costing-do">{T.charge(pesosRound(d.suggested_price))}</strong>{' '}
            {T.orLower(pesosRound(costToTarget(d)))}
          </p>
        </section>
      )}
      <dl className="costing-summary" aria-label={T.summary}>
        <Figure label={T.colPrice} value={pesos(d.price)} />
        <Figure label={T.colPriceNet} value={pesos(d.price_net)} />
        <Figure label={T.colCost} value={d.cost == null ? T.noCost : pesos(d.cost)} />
        <div>
          <dt>{T.colMargin}</dt>
          <dd>
            <Margin dish={d} withGoal={false} />
          </dd>
        </div>
        <Figure label={T.colGoal} value={marginAgainstGoal(d).goal} />
        <Figure label={T.colProfit} value={d.margin == null ? T.none : pesos(d.margin)} />
        <Figure
          label={T.colMarginCard}
          value={d.margin_after_card_fee == null ? T.none : pesos(d.margin_after_card_fee)}
        />
      </dl>
      {!d.over_target && d.cost != null && <p className="hint">{T.noSuggested}</p>}
      {failed !== null ? (
        <p className="notice notice-error" role="alert">
          {failed}
        </p>
      ) : data === null ? (
        <p className="hint costing-loading" role="status">
          <Spinner /> {T.detailLoading}
        </p>
      ) : (
        <Components admin={admin} detail={data} />
      )}
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Components({ admin, detail }: { admin: AdminContextValue; detail: DishCostDetail }) {
  const T = S.dishCosts;
  const top = topComponents(detail.components, HISTORY_OF);
  return (
    <>
      <h3 className="costing-sub">{T.components}</h3>
      {detail.components.length === 0 ? (
        <p className="hint">{T.noComponents}</p>
      ) : (
        <div className="costing-scroll" tabIndex={0} role="region" aria-label={T.componentsLabel}>
          <table className="costing-table">
            <thead>
              <tr>
                <th scope="col">{T.colIngredient}</th>
                <th scope="col" className="num">
                  {T.colQty}
                </th>
                <th scope="col" className="num">
                  {T.colUnitCost}
                </th>
                <th scope="col" className="num">
                  {T.colCost}
                </th>
                <th scope="col" className="num">
                  {T.colShare}
                </th>
              </tr>
            </thead>
            <tbody>
              {detail.components.map((c) => (
                <tr key={c.ingredient_id}>
                  <th scope="row">
                    {c.name}
                    {c.is_prepared === true && (
                      <span className="chip chip-neutral">{T.prepared}</span>
                    )}
                    {c.price_changed_on != null && (
                      <span className="chip chip-warn">
                        {T.priceChanged(dateEs(c.price_changed_on))}
                      </span>
                    )}
                    {c.unit_cost == null && <span className="chip chip-neutral">{T.noPrice}</span>}
                  </th>
                  <td className="num">
                    {fewerZeros(c.qty_base)} {c.base_unit}
                  </td>
                  <td className="num">
                    {c.unit_cost == null ? T.none : `$${fewerZeros(c.unit_cost)} / ${c.base_unit}`}
                  </td>
                  <td className="num">{c.cost == null ? T.noCost : pesos(c.cost)}</td>
                  <td className="num">{pct1(c.share_pct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {top.length > 0 && (
        <section className="stack" aria-label={T.history}>
          <h3 className="costing-sub">{T.history}</h3>
          {top.map((c) => (
            <PriceHistory key={c.ingredient_id} admin={admin} component={c} />
          ))}
        </section>
      )}
    </>
  );
}
