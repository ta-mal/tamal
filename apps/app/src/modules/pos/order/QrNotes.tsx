import type { Order } from '@tamal/api-client';
import { useState } from 'react';
import { canCloseAgain } from '../../../local/orderDocs';
import { useOrderCommands } from '../../../local/orderStore';
import { activeQrCheckouts, isOverpaid } from '../../../local/qrPay';
import { S } from '../../../strings';
import { usePosContext } from '../PosContext';
import { messageOf } from '../useOrderActions';

const T = S.pos.qr;

interface Props {
  order: Order;
  /** The device's clock: when a checkout's hold has passed it no longer shows. */
  now: number;
}

/**
 * What the waiter must know about pay at the table (#880), above the order: a guest paying by QR
 * (a warning, never a block: the tablet may be offline and the guest may have walked away),
 * a check paid twice, and a table paid in full that only needs closing. The server never closes
 * an order; "Cerrar mesa" is one tap and waits while a capture is not confirmed.
 */
export function QrNotes({ order, now }: Props) {
  const commands = useOrderCommands();
  const pos = usePosContext();
  const [failed, setFailed] = useState<string | null>(null);
  const checkouts = activeQrCheckouts(order, now);
  const capturing = checkouts.some((c) => c.capturing);
  // A reopened check has its own note and button (#727).
  // Paid twice: a manager refunds one payment first, so the table is not offered for closing.
  const closable =
    (order.reopen_count ?? 0) === 0 &&
    !isOverpaid(order) &&
    canCloseAgain(order, { by: pos?.staffId ?? '', deviceId: pos?.deviceId ?? '', now });
  return (
    <>
      {/* One live region, mounted empty and kept: a screen reader reads what is added to it,
          not a region that appears with its text already inside (#908). */}
      {/* TODO: #935 this empty region adds a blank grid row on every order screen. */}
      <div role="status" data-testid="qr-live">
        {checkouts.length > 0 && (
          <div className="pos-reopened pos-qr-note" data-testid="qr-paying">
            <span>
              <b>{capturing ? T.capturing : T.paying}</b>
              {!capturing && <span className="pos-qr-hint">{T.payingHint}</span>}
            </span>
          </div>
        )}
        {closable && (
          <div className="pos-reopened pos-qr-note is-done" data-testid="qr-settled">
            <span>{T.settledNote}</span>
            <button
              type="button"
              className="btn btn-primary btn-pos"
              onClick={() => {
                if (commands === null) return;
                setFailed(null);
                commands.closeAgain(order.id).catch((failure: unknown) => {
                  setFailed(messageOf(failure));
                });
              }}
            >
              {T.closeTable}
            </button>
            {failed !== null && <span role="alert">{failed}</span>}
          </div>
        )}
      </div>
      {isOverpaid(order) && (
        <div className="pos-reopened pos-qr-note is-bad" role="alert" data-testid="qr-overpaid">
          <span>
            <b>{T.overpaid}</b>
            <span className="pos-qr-hint">{T.overpaidHint}</span>
          </span>
        </div>
      )}
    </>
  );
}
