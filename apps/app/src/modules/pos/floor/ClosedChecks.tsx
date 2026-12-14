import type { Order } from '@tamal/api-client';
import { useId } from 'react';
import { useClosedChecks } from '../../../local/orderStore';
import { formatCentavos, S } from '../../../strings';
import { orderTitle } from '../orders';
import type { OrderTarget } from '../useOrderActions';

const timeOf = (iso: string | null | undefined) =>
  new Date(iso ?? '').toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

/**
 * The checks closed in the last 12 hours (#727): where a person finds one to reopen. Tapping
 * one opens its order screen, which says it is closed and offers "Reabrir cuenta".
 */
// TODO: #727 reprint the receipt of a closed check from this list (`printReceipt` exists; needs
// `pos.pay` and a button on each row).
export function ClosedChecks({ onOrder }: { onOrder: (target: OrderTarget) => void }) {
  const checks: Order[] = useClosedChecks();
  const heading = useId();
  return (
    <section className="pos-area" aria-labelledby={heading}>
      <div className="pos-area-head">
        <h3 id={heading}>{S.pos.floor.closedChecks}</h3>
        <span>{S.pos.floor.closedChecksHint}</span>
      </div>
      {checks.length === 0 ? (
        <p className="pos-detail-empty">{S.pos.floor.closedChecksEmpty}</p>
      ) : (
        <ul className="pos-card-list" data-testid="closed-checks">
          {checks.map((order) => (
            <li key={order.id}>
              <button
                type="button"
                className="pos-card is-closed"
                data-order-id={order.id}
                onClick={() => {
                  onOrder({
                    orderId: order.id,
                    tableId: order.table_id ?? null,
                    tableLabel: order.table_label ?? null,
                  });
                }}
              >
                <span className="pos-card-text">
                  <b>
                    {orderTitle(order)} <small className="pos-folio">{order.folio}</small>
                  </b>
                  <small>{S.pos.floor.closedAt(timeOf(order.closed_at))}</small>
                </span>
                <span className="pos-card-end">
                  <span className="pos-card-amount">{formatCentavos(order.totals.total)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
