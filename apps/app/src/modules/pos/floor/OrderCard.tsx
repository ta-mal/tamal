import type { Order } from '@tamal/api-client';
import { memo } from 'react';
import { formatCentavos, S } from '../../../strings';
import { Icon, type IconName } from '../../../ui/Icon';
import { minutesOpen, orderTitle, stageOf } from '../orders';
import { OrderFacts, STAGE_PILL } from './TableTile';

const CHANNEL_ICON: Readonly<Record<Order['channel'], IconName>> = {
  dine_in: 'tables',
  takeout: 'bag',
  counter: 'bolt',
  delivery: 'truck',
};

interface OrderCardProps {
  order: Order;
  now: number;
  who: (staffId: string) => string | null;
  onOpen: (order: Order) => void;
}

/**
 * One open order as a row to tap: among the orders with no table, and when a table has more
 * than one. The folio tells two takeaway orders apart.
 */
export const OrderCard = memo(function OrderCard({ order, now, who, onOpen }: OrderCardProps) {
  const stage = stageOf(order, now);
  const minutes = minutesOpen(order, now);
  return (
    <button
      type="button"
      className={`pos-card is-${stage}`}
      data-order-id={order.id}
      onClick={() => {
        onOpen(order);
      }}
    >
      <span className="pos-card-badge" aria-hidden="true">
        {order.table_label ?? <Icon name={CHANNEL_ICON[order.channel]} />}
      </span>
      <span className="pos-card-text">
        <b>
          {orderTitle(order)} <small className="pos-folio">{order.folio}</small>
        </b>
        <small>
          <OrderFacts order={order} who={who(order.assigned_to)} minutes={minutes} />
        </small>
      </span>
      <span className="pos-card-end">
        <span className="pos-card-amount">{formatCentavos(order.totals.total)}</span>
        {stage !== 'open' && <span className={STAGE_PILL[stage]}>{S.pos.stage[stage]}</span>}
      </span>
    </button>
  );
});
