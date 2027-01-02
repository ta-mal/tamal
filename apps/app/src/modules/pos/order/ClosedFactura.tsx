import type { Order } from '@tamal/api-client';
import { S } from '../../../strings';
import { FacturaAsk } from './FacturaAsk';
import { seatCheckName } from './seatChecks';

/**
 * TM-2322 (waiter loop r167, proposed, recommended default): "Pide factura" on a closed account
 * and on a reopened bill that is paid in full, the same button and the same "Factura pedida" as
 * on Cuenta and Cobrado, with no PIN (it is data only: no amount changes). One button for a bill
 * with one check; a split bill gets one per check, each named, as Cuenta does.
 */
export function ClosedFactura({ order }: { order: Order }) {
  // TODO: #2324 a whole-order request made on Cuenta shows no "Factura pedida" on these buttons.
  if (order.checks.length < 2) {
    return <FacturaAsk orderId={order.id} checkId={order.checks[0]?.id ?? null} />;
  }
  return (
    <>
      {order.checks.map((check) => (
        <FacturaAsk
          key={check.id}
          orderId={order.id}
          checkId={check.id}
          of={seatCheckName(order, check) ?? S.pos.ticket.billSheetCheck(check.seq)}
        />
      ))}
    </>
  );
}
