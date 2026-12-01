import { useParams } from 'react-router';
import { q } from '../../../local/index';
import { useLocal } from '../../../local/react';
import { es } from '../../../strings';
import { Button } from '../../../ui/Button';
import { EmptyState, ErrorState, LoadingState } from '../../../ui/States';
import { OrderHeader, useLeaveOrder } from './OrderHeader';

/**
 * An order, as far as #164 goes: it was opened, it has its header, and it can be found again
 * from the floor. #165 replaces the body with the menu and the ticket.
 */
export function OrderScreen() {
  const { orderId = '' } = useParams();
  const order = useLocal(q.order(orderId));
  const leave = useLeaveOrder(order.data);
  const back = <Button onClick={leave}>{es.pos.orderStub.backToFloor}</Button>;

  return (
    <>
      <OrderHeader
        order={order.data ?? null}
        fallbackTitle={es.pos.orderStub.title}
        onBack={leave}
      />
      {order.error !== null ? (
        <ErrorState
          onRetry={() => {
            void order.refetch();
          }}
        />
      ) : order.data === undefined ? (
        <LoadingState />
      ) : order.data === null ? (
        <EmptyState icon="receipt" title={es.pos.orderStub.missingTitle} action={back}>
          {es.pos.orderStub.missingBody}
        </EmptyState>
      ) : order.data.status !== 'open' ? (
        <EmptyState icon="receipt" title={es.pos.orderStub.closedTitle} action={back}>
          {es.pos.orderStub.closedBody}
        </EmptyState>
      ) : (
        <EmptyState icon="receipt" title={es.pos.orderStub.title} action={back}>
          {es.pos.orderStub.body}
        </EmptyState>
      )}
    </>
  );
}
