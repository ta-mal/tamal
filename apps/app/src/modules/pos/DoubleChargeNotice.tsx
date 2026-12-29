import { useEffect, useState } from 'react';
import { useOrderCommands } from '../../local/orderStore';
import { chargedOf } from '../../local/doubleCharge';
import { formatCentavos, S } from '../../strings';
import { usePosContext } from './PosContext';
import { noticeOf } from './doubleChargeView';
import { clearUndo } from './undoOffer';
import { useDoubleCharges } from './useDoubleCharges';
import { messageOf } from './useOrderActions';
import './doubleCharge.css';

const T = S.pos.pay.double;
const DONE_MS = 8_000;

/** The notices the person closed with "Entendido" on this tablet (the manager still sees them). */
const dismissed = new Set<string>();

/**
 * TM-2151 (proposed, recommended default (waiter loop r130)): the person whose payment came after
 * another tablet had already charged the whole bill reads it on the screen she is on: "Esta cuenta
 * ya la cobró Ana a las 14:28. Tu cobro de $130.00 sobra." While her own "Deshacer cobro" could
 * still take it back (#1287: same person, same window, no PIN), "Deshacer mi cobro" does, by the
 * payment's id (a reversal and a reopening, never a rewrite), and closes the bill again, which the
 * other payment still pays. Past that window a manager reverses it from the closed bill, with
 * their PIN, as today. A cash payment adds that the cash goes back to the guest.
 */
export function DoubleChargeNotice() {
  const pos = usePosContext();
  const commands = useOrderCommands();
  const { rows, names } = useDoubleCharges();
  const [, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const mine =
    pos === null
      ? []
      : rows.filter(
          ({ charge }) =>
            charge.payment.created_by === pos.staffId &&
            charge.payment.device_id === pos.deviceId &&
            !dismissed.has(charge.payment.id),
        );
  const row = mine[0] ?? null;
  const paymentId = row?.charge.payment.id ?? null;
  // The one-tap undo ends with its window: read the clock again each second while it shows.
  useEffect(() => {
    if (paymentId === null) return undefined;
    // The plain "Deshacer cobro" of the same payment would leave the bill open: this one closes it.
    clearUndo();
    const timer = window.setInterval(() => {
      setTick((n) => n + 1);
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [paymentId]);
  useEffect(() => {
    if (done === null) return undefined;
    const timer = window.setTimeout(() => {
      setDone(null);
    }, DONE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [done]);

  const notice = row === null ? null : noticeOf(row, names, Date.now());
  const undo = async () => {
    if (row === null || commands === null || busy) return;
    const { order, charge, label } = row;
    setBusy(true);
    setError(null);
    try {
      await commands.undoCharge(order.id, charge.payment.id);
      // The other tablet's payment still pays the bill: it closes again, as it was.
      await commands.closeAgain(order.id);
      setDone(T.done(label, formatCentavos(chargedOf(charge)), charge.payment.method === 'cash'));
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  // The live region stays mounted and empty: a screen reader announces what is added to it.
  return (
    <div className="pos-double" role="status" data-testid="double-charge">
      {row !== null && notice !== null && (
        <section className="pos-double-card" aria-label={notice.title}>
          <h2>{notice.title}</h2>
          <p data-testid="double-charge-body">{notice.body}</p>
          {notice.cash !== null && <p>{notice.cash}</p>}
          {!notice.canUndo && <p className="pos-double-late">{T.late}</p>}
          {error !== null && (
            <p className="pos-receipt-note is-bad" role="alert">
              {error}
            </p>
          )}
          <div className="pos-double-actions">
            <button
              type="button"
              className="btn btn-outline btn-pos"
              disabled={busy}
              onClick={() => {
                dismissed.add(row.charge.payment.id);
                setError(null);
                setTick((n) => n + 1);
              }}
            >
              {T.dismiss}
            </button>
            {notice.canUndo && (
              <button
                type="button"
                className="btn btn-primary btn-pos"
                data-testid="double-charge-undo"
                disabled={busy}
                aria-busy={busy}
                onClick={() => {
                  void undo();
                }}
              >
                {T.undo}
              </button>
            )}
          </div>
        </section>
      )}
      {row === null && done !== null && (
        <p className="pos-double-done" data-testid="double-charge-done">
          {done}
        </p>
      )}
    </div>
  );
}
