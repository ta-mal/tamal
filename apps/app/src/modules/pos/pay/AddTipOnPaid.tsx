import { hasPermission, type Order, type Payment } from '@tamal/api-client';
import { useState } from 'react';
import { isTipOnly } from '../../../local/tipAfterDocs';
import { formatCentavos, S } from '../../../strings';
import { TipAfterPanel, usePaymentShiftOpen } from '../order/TipAfterSheet';
import { usePosContext } from '../PosContext';
import { clearUndo } from '../undoOffer';

const T = S.pos.tipAfter;

/**
 * #2043 (proposed): "Agregar propina" on the Cobrado sheet of a charge that closed the bill, for
 * the guest who says "put the tip on the card" right after it went through. Once the tip is
 * added the sheet says so, and "Deshacer cobro" goes: taking back the charge would leave its tip
 * standing on its own.
 */
export function AddTipOnPaid({ order, payment }: { order: Order; payment: Payment }) {
  const pos = usePosContext();
  const may = pos !== null && hasPermission(pos.permissions, 'pos.pay');
  const shiftOpen = usePaymentShiftOpen(may ? pos.deviceId : null, order);
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<number | null>(null);
  const offered =
    may &&
    order.status === 'closed' &&
    payment.reversal == null &&
    (payment.method === 'card' || payment.method === 'cash') &&
    !isTipOnly(payment);
  if (!offered) return null;
  return (
    <>
      {added !== null ? (
        <p className="pos-paid-tip" role="status" data-testid="tip-after-done">
          {T.done(formatCentavos(added))}
        </p>
      ) : (
        <button
          type="button"
          className="btn btn-outline btn-pos"
          data-testid="add-tip-paid"
          disabled={shiftOpen === false}
          onClick={() => {
            setOpen(true);
          }}
        >
          {T.button}
        </button>
      )}
      {added === null && shiftOpen === false && <p className="pos-paid-note">{T.noShift}</p>}
      {/* TODO: #2083 Escape on this sheet also closes the Cobrado sheet under it */}
      {open && (
        <TipAfterPanel
          order={order}
          payment={payment}
          shiftOpen={shiftOpen}
          onClose={() => {
            setOpen(false);
          }}
          onDone={(tip) => {
            setAdded(tip);
            clearUndo();
          }}
        />
      )}
    </>
  );
}
