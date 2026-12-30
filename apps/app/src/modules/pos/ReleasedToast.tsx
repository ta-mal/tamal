import { useEffect, useState } from 'react';
import { useOrderCommands, type DishInput } from '../../local/orderStore';
import { S } from '../../strings';
import { messageOf, type OrderTarget } from './useOrderActions';

/** How long "Deshacer" stays offered (design 5.7, section 8 "Undo toast"). */
export const RELEASED_TOAST_MS = 5_000;

/** #1922: the table the last dish was taken off, freed; what Deshacer would put back. */
export interface ReleasedNotice {
  /** "Mesa 5". */
  title: string;
  tableId: string;
  tableLabel: string | null;
  /** The dishes taken off, as the waiter would add them again. None: no Deshacer. */
  dishes: DishInput[];
}

const T = S.pos.release;

/**
 * "Mesa 5 liberada · Deshacer" for 5 seconds (#1922, proposed, "liberar-mesa"), wherever the
 * waiter is: on the table, which is free again, or back on Mesas. Deshacer adds the dishes back
 * as the waiter would (a new bill, or the one the table has by then) and opens it. It is never a
 * reopening: the released bill stays cancelled.
 */
export function ReleasedToast({
  notice,
  onGone,
  onOpen,
}: {
  notice: ReleasedNotice | null;
  onGone: () => void;
  onOpen: (target: OrderTarget) => void;
}) {
  const commands = useOrderCommands();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (notice === null || busy) return;
    const timer = window.setTimeout(onGone, RELEASED_TOAST_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [notice, busy, onGone]);
  useEffect(() => {
    if (error === null) return;
    const timer = window.setTimeout(() => {
      setError(null);
    }, RELEASED_TOAST_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [error]);

  const undo = async (shown: ReleasedNotice) => {
    if (commands === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      let orderId: string | null = null;
      for (const dish of shown.dishes) {
        // The first dish opens a bill on the table (or joins the one opened meanwhile).
        const saved = await commands.addDish({ orderId, tableId: shown.tableId }, dish);
        orderId = saved.id;
      }
      onGone();
      if (orderId !== null) {
        onOpen({ orderId, tableId: shown.tableId, tableLabel: shown.tableLabel });
      }
    } catch (failure) {
      onGone();
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  // The live region stays mounted and empty: a screen reader announces what is added to it.
  return (
    <div className="pos-toasts is-sent" role="status" data-testid="released-toast">
      {notice !== null && (
        <p className="pos-toast">
          {T.toast(notice.title)}
          {notice.dishes.length > 0 && (
            <button
              type="button"
              className="pos-toast-action"
              disabled={busy}
              onClick={() => {
                void undo(notice);
              }}
            >
              {T.undo}
            </button>
          )}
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
