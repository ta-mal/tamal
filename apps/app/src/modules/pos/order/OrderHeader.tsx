import type { Order } from '@tamal/api-client';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useServices } from '../../../app/services';
import { usePos } from '../../../local/react';
import { useUser } from '../../../session/useSession';
import { OnlineDot } from '../../../shell/ConnectionBanner';
import { useDocumentTitle } from '../../../shell/ScreenHeader';
import { es } from '../../../strings';
import { IconButton } from '../../../ui/Button';
import { EMPTY_ORDER_REASON, POS_CHOICES } from '../config';
import { useNow, useSayError, useWho } from '../hooks';
import { minutesOpen, orderTitle } from '../orders';
import { floorPath } from '../paths';

/** An open order nobody added anything to: cancelling it loses nothing. */
function leavesNothing(order: Order): boolean {
  return (
    POS_CHOICES.freeEmptyOrderOnLeave &&
    order.status === 'open' &&
    (order.lines ?? []).length === 0 &&
    (order.payments ?? []).length === 0
  );
}

/**
 * The way back to the floor. An order that never had a dish, opened by the person leaving it,
 * is cancelled on the way out, so a table opened by mistake does not stay taken at $0
 * (`POS_CHOICES.freeEmptyOrderOnLeave`). Only that person's: the same order may be open on another
 * device whose waiter is about to add to it.
 */
export function useLeaveOrder(order: Order | null | undefined): () => void {
  const pos = usePos();
  const user = useUser();
  const navigate = useNavigate();
  const { toasts } = useServices();
  const sayError = useSayError();
  return () => {
    if (order != null && leavesNothing(order) && order.opened_by === user.id) {
      const title = orderTitle(order);
      pos.cancelOrder(order.id, { reasonCode: EMPTY_ORDER_REASON }).then(() => {
        toasts.show({
          text: order.table_id == null ? es.pos.floor.discarded(title) : es.pos.floor.freed(title),
        });
      }, sayError);
    }
    void navigate(floorPath());
  };
}

interface OrderHeaderProps {
  /** Null while the order is being read, or when the device does not have it. */
  order: Order | null;
  /** What the bar says when there is no order to name. */
  fallbackTitle: string;
  onBack: () => void;
  actions?: ReactNode;
}

/**
 * The bar at the top of an order: the way back to the floor at every size (an order is a
 * task you leave, not a place in the navigation), which order it is, and whose.
 */
export function OrderHeader({ order, fallbackTitle, onBack, actions }: OrderHeaderProps) {
  const who = useWho();
  const now = useNow();
  const title = order === null ? fallbackTitle : orderTitle(order);
  useDocumentTitle(title);
  const facts =
    order === null
      ? []
      : [
          order.folio,
          order.guests == null ? null : es.pos.guests(order.guests),
          who(order.assigned_to),
          order.status === 'open' ? es.pos.elapsed(minutesOpen(order, now)) : null,
        ].filter((fact): fact is string => fact !== null);
  return (
    <header className="topbar">
      <span className="topbar-back">
        <IconButton icon="back" label={es.pos.orderStub.backToFloor} onClick={onBack} />
      </span>
      <div className="topbar-title">
        <h1>{title}</h1>
        {facts.length > 0 && <small>{es.pos.orderStub.head(facts)}</small>}
      </div>
      <div className="topbar-actions">
        <OnlineDot />
        {actions}
      </div>
    </header>
  );
}
