import { useCallback } from 'react';
import type { CostComponent, IngredientPricePoint } from '@tamal/api-client';
import { S } from '../../../strings';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import { dateEs, fewerZeros } from './costing';

/** The price history of one ingredient of the dish. A failure here never hides the dish. */
export function PriceHistory({
  admin,
  component,
}: {
  admin: AdminContextValue;
  component: CostComponent;
}) {
  const T = S.dishCosts;
  const { api, onExpired } = admin;
  const fetchPoints = useCallback(
    async (): Promise<IngredientPricePoint[]> =>
      api.listAll('getIngredientPriceHistory', { path: { id: component.ingredient_id } }),
    [api, component.ingredient_id],
  );
  const { data, failed } = useServerData(
    fetchPoints,
    component.ingredient_id,
    onExpired,
    T.historyError,
  );
  return (
    <div className="costing-history">
      <h5>{T.historyOf(component.name)}</h5>
      {failed !== null ? (
        <p className="hint">{failed}</p>
      ) : data === null ? (
        <p className="hint" role="status">
          {T.historyLoading}
        </p>
      ) : data.length === 0 ? (
        <p className="hint">{T.historyEmpty}</p>
      ) : (
        <ul>
          {[...data]
            .sort((a, b) => b.effective_from.localeCompare(a.effective_from))
            .map((p) => (
              <li key={`${p.effective_from}-${p.source}-${p.unit_price}-${p.purchase_id ?? ''}`}>
                {T.historyRow(
                  dateEs(p.effective_from),
                  `$${fewerZeros(p.unit_price)}`,
                  component.base_unit,
                )}
                {' · '}
                {T.sources[p.source]}
                {p.supplier_name != null && ` · ${p.supplier_name}`}
                {p.change_pct != null && (
                  <span className="chip chip-warn">{T.changePct(p.change_pct)}</span>
                )}
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}
