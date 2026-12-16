import { useEffect } from 'react';
import { S } from '../../strings';
import type { OrderTarget } from './useOrderActions';

/** How long "Volver a la mesa" stays offered (design 5.3). */
export const SENT_TOAST_MS = 5_000;

export interface SentNotice {
  /** The order that was sent, to go back to. */
  target: OrderTarget;
  text: string;
}

/** "Mesa 7: enviado a Cocina y Barra" with a way back to the table, for 5 seconds. */
export function SentToast({
  notice,
  onBack,
  onGone,
}: {
  notice: SentNotice | null;
  onBack: (target: OrderTarget) => void;
  onGone: () => void;
}) {
  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(onGone, SENT_TOAST_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [notice, onGone]);

  // The live region stays mounted and empty: a screen reader announces what is added to it.
  return (
    <div className="pos-toasts is-sent" role="status" data-testid="sent-toast">
      {notice !== null && (
        <p className="pos-toast">
          {notice.text}
          <button
            type="button"
            className="pos-toast-action"
            onClick={() => {
              onBack(notice.target);
            }}
          >
            {S.pos.ticket.backToTable}
          </button>
        </p>
      )}
    </div>
  );
}
