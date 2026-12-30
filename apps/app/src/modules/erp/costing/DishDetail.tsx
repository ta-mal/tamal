import { type ReactNode, useCallback } from 'react';
import type { DishCost, DishCostDetail } from '@tamal/api-client';
import { S } from '../../../strings';
import { Spinner } from '../../../ui/Shell';
import { SlidePanel } from '../../../ui/SlidePanel';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import { dateEs, fewerZeros, pct1, pesos, topComponents } from './costing';
import { Cost, CostBar, Dot, Profit } from './DishRows';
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
  hasRecipe,
  color,
  onClose,
}: {
  admin: AdminContextValue;
  locationId: string;
  dish: DishCost;
  hasRecipe: boolean;
  /** The colour of the cost, as CSS. */
  color: string;
  onClose: () => void;
}) {
  const { api, onExpired } = admin;
  const T = S.dishCosts;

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
    <SlidePanel title={dish.name} onClose={onClose}>
      <div className="stack costing-detail">
        {d.confidence === 'estimated' && (
          <p>
            <span className="chip chip-warn">{T.estimated}</span>
          </p>
        )}
        <CostBar dish={d} color={color} />
        <dl className="costing-summary" aria-label={T.summary}>
          <Figure label={T.colPrice}>{pesos(d.price)}</Figure>
          <Figure label={T.colPriceNet}>{pesos(d.price_net)}</Figure>
          <Figure label={T.colCost} dot={color}>
            <Cost dish={d} hasRecipe={hasRecipe} />
          </Figure>
          <Figure label={T.colProfit} dot="var(--profit-soft)">
            <Profit dish={d} />
          </Figure>
          {d.margin_after_card_fee != null && (
            <Figure label={T.colProfitCard}>{pesos(d.margin_after_card_fee)}</Figure>
          )}
        </dl>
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
    </SlidePanel>
  );
}

function Figure({ label, dot, children }: { label: string; dot?: string; children: ReactNode }) {
  return (
    <div>
      <dt>
        {dot !== undefined && <Dot color={dot} />}
        {label}
      </dt>
      <dd>{children}</dd>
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
                  <td className="num">{c.cost == null ? T.none : pesos(c.cost)}</td>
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
