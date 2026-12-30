import { useEffect } from 'react';
import { S } from '../../../strings';

/** How long the notice stays (like the 5 s of the other table toasts). */
export const JOINED_TOAST_MS = 5_000;

/** TM-2197: the bill `from` went into the bill `to`. */
export interface JoinedNotice {
  /** "Mesa 6". */
  from: string;
  /** "Mesa 5". */
  to: string;
}

/**
 * "Mesa 6 pasó a Mesa 5. Unir no se puede deshacer." for 5 seconds after a join (proposed,
 * recommended default, waiter loop r141). No Deshacer: only a manager takes a join back.
 */
export function JoinedToast({
  notice,
  onGone,
}: {
  notice: JoinedNotice | null;
  onGone: () => void;
}) {
  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(onGone, JOINED_TOAST_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [notice, onGone]);
  // The live region stays mounted and empty: a screen reader announces what is added to it.
  return (
    <div className="pos-toasts is-sent" role="status" data-testid="joined-toast">
      {notice !== null && (
        <p className="pos-toast">{S.pos.transferSheet.joinedToast(notice.from, notice.to)}</p>
      )}
    </div>
  );
}
