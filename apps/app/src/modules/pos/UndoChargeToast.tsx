import { useEffect, useState } from 'react';
import { useOrderCommands } from '../../local/orderStore';
import { S } from '../../strings';
import { usePosContext } from './PosContext';
import { messageOf, type OrderTarget } from './useOrderActions';
import {
  clearUndo,
  setUndoOnSheet,
  type UndoOffer,
  useUndoOffer,
  useUndoOnSheet,
} from './undoOffer';

const T = S.pos.pay.undo;
const DONE_MS = 6_000;

/** What the person who charged does with the offer: take the charge back, or read why not. */
export function useUndoCharge(): {
  offer: UndoOffer | null;
  busy: boolean;
  error: string | null;
  undo: () => Promise<boolean>;
} {
  const standing = useUndoOffer();
  const pos = usePosContext();
  // Only the person who took the payment may undo it (the server's rule too).
  const offer = standing !== null && pos?.staffId === standing.by ? standing : null;
  const commands = useOrderCommands();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What went wrong is read for a few seconds, like the "cobro deshecho" notice, then it goes.
  useEffect(() => {
    if (error === null) return;
    const timer = window.setTimeout(() => {
      setError(null);
    }, DONE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [error]);
  const undo = async (): Promise<boolean> => {
    if (offer === null || commands === null || busy) return false;
    setBusy(true);
    setError(null);
    try {
      await commands.undoCharge(offer.orderId, offer.paymentId);
      clearUndo();
      return true;
    } catch (failure) {
      setError(messageOf(failure));
      clearUndo();
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { offer, busy, error, undo };
}

/**
 * "Deshacer cobro" (#1287) on the Cobrado sheet: for 10 seconds after a cash payment (a minute
 * after a card payment, #1610), its taker takes it back with one tap. The toast, which shows the same button once
 * the sheet is gone, stays out of the way while this one is up.
 */
export function UndoOnSheet({ paymentId, onUndone }: { paymentId: string; onUndone: () => void }) {
  const { offer, busy, error, undo } = useUndoCharge();
  useEffect(() => {
    setUndoOnSheet(true);
    return () => {
      setUndoOnSheet(false);
    };
  }, []);
  if (offer?.paymentId !== paymentId) {
    return error === null ? null : (
      <p className="pos-receipt-note is-bad" role="alert">
        {error}
      </p>
    );
  }
  return (
    <button
      type="button"
      className="btn btn-outline btn-pos"
      data-testid="undo-charge-sheet"
      disabled={busy}
      onClick={() => {
        void undo().then((ok) => {
          if (ok) onUndone();
        });
      }}
    >
      {T.button}
    </button>
  );
}

/**
 * "Mesa 4: cobro cerrado. Deshacer cobro" for 10 seconds wherever the waiter is after charging
 * (#1287), then, once undone, "cobro deshecho" with a way to the open bill. The Cobrado sheet
 * has the same button while it covers the screen.
 */
export function UndoChargeToast({ onOpen }: { onOpen: (target: OrderTarget) => void }) {
  const { offer: standing, busy, error, undo } = useUndoCharge();
  const onSheet = useUndoOnSheet();
  // A part payment is undone on the Cobrado sheet only: a toast would sit over the bar of the
  // order that is still open for 10 seconds. So is a card payment (#1610): until "Listo".
  const offer =
    onSheet || standing?.closed === false || standing?.method === 'card' ? null : standing;
  const [done, setDone] = useState<{ target: OrderTarget; text: string } | null>(null);
  useEffect(() => {
    if (done === null) return;
    const timer = window.setTimeout(() => {
      setDone(null);
    }, DONE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [done]);
  // The live region stays mounted and empty: a screen reader announces what is added to it.
  return (
    <div className="pos-toasts is-undo" role="status" data-testid="undo-toast">
      {offer !== null && (
        <p className="pos-toast">
          {T.shown(offer.label)}
          <button
            type="button"
            className="pos-toast-action"
            disabled={busy}
            data-testid="undo-charge"
            onClick={() => {
              const { label, orderId, tableId, tableLabel } = offer;
              void undo().then((ok) => {
                if (ok) {
                  setDone({
                    target: { orderId, tableId, tableLabel },
                    text: T.done(label),
                  });
                }
              });
            }}
          >
            {T.button}
          </button>
        </p>
      )}
      {offer === null && done !== null && (
        <p className="pos-toast">
          {done.text}
          <button
            type="button"
            className="pos-toast-action"
            onClick={() => {
              const { target } = done;
              setDone(null);
              onOpen(target);
            }}
          >
            {T.open}
          </button>
        </p>
      )}
      {error !== null && (
        <p className="pos-toast is-bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
