import type { Order } from '@tamal/api-client';
import { memo } from 'react';
import { S } from '../../../strings';
import { Icon, type IconName } from '../../../ui/Icon';
import { amountText, minutesOpen, orderTitle, stageOf } from '../orders';
import type { KitchenWait } from './kitchenWait';
import type { ReadyAge } from './readyAge';
import { Said } from './Said';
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
  /** #1600: the kitchen's state of an order with no table: "Lista para entregar" or the wait. */
  wait?: KitchenWait | null | undefined;
  /** #1600: the one-line summary of the dishes; left out or empty: no line. */
  summary?: string | undefined;
  /** #1649: "13:40", when the guest comes for a take-out for later; left out: none. */
  pickup?: string | null | undefined;
  /** #1903: the sent dishes that ran out before the kitchen finished them; left out: none. */
  outDishes?: readonly string[] | undefined;
  /** TM-2309: how long the ready bag has waited; left out: the pill says no age. */
  readyAge?: ReadyAge | null | undefined;
}

/**
 * One open order as a row to tap: among the orders with no table, and when a table has more
 * than one. The folio tells two takeaway orders apart; an order with no name shows it in full
 * colour, as that is all that tells its bag from another.
 */
export const OrderCard = memo(function OrderCard({
  order,
  now,
  who,
  onOpen,
  wait,
  summary,
  pickup,
  outDishes,
  readyAge,
}: OrderCardProps) {
  const stage = stageOf(order, now);
  const minutes = minutesOpen(order, now);
  const unnamed = order.table_label == null && (order.name == null || order.name === '');
  return (
    <button
      type="button"
      className={`pos-card is-${stage}${wait?.state === 'ready' ? ' is-ready' : ''}`}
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
          {orderTitle(order)}{' '}
          <small className={`pos-folio${unnamed ? ' is-bare' : ''}`}>{order.folio}</small>
        </b>
        <small>
          <OrderFacts
            order={order}
            who={who(order.assigned_to)}
            minutes={minutes}
            pickup={pickup}
            {...(wait?.state === 'waiting'
              ? { waiting: { minutes: wait.minutes, slow: wait.slow } }
              : {})}
          />
        </small>
        {summary !== undefined && summary !== '' && (
          <small className="pos-card-dishes" data-testid="card-dishes">
            {summary}
          </small>
        )}
        {wait?.state === 'held' && (
          <span className="pos-pill pos-card-held" data-testid="card-kitchen-held">
            <Icon name="clock" />
            {S.pos.kitchen.held}
          </span>
        )}
        {wait?.state === 'ready' && (
          <span
            className={`pos-pill is-ready pos-card-ready${readyAge?.late === true ? ' is-late' : ''}`}
            data-testid="card-kitchen-ready"
          >
            <Icon name="check" />
            {readyAge == null ? (
              S.pos.kitchen.readyTakeout
            ) : (
              // TM-2309: "Lista hace 6 min", amber from 10 minutes; the words say "se enfría".
              <Said
                seen={S.pos.kitchen.readyAge(readyAge.minutes)}
                spoken={S.pos.kitchen.readyAgeSpoken(readyAge.minutes, readyAge.late)}
              />
            )}
          </span>
        )}
        {outDishes !== undefined && outDishes.length > 0 && (
          // #1903: a take-out's dish that will not come, in red like a table's tile.
          <span className="pos-table-out" data-testid="card-sold-out">
            {S.pos.floor.soldOut(outDishes)}
          </span>
        )}
      </span>
      <span className="pos-card-end">
        <span className="pos-card-amount">{amountText(order)}</span>
        {stage !== 'open' && <span className={STAGE_PILL[stage]}>{S.pos.stage[stage]}</span>}
      </span>
    </button>
  );
});
