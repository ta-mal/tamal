import { useEffect } from 'react';
import { S } from '../../../strings';

/** How long "Otro extra" stays offered (design 08 section 5.2, as the 5 s of "Deshacer"). */
export const ADDED_TOAST_MS = 5_000;

/** "Gringa + queso en el pedido", with the way to add another extra to that same line. */
export interface AddedNotice {
  /** The ticket row the dish landed on. */
  rowKey: string;
  text: string;
  /** "extra": offers "Otro extra". "one": a face tap, offers "Deshacer" (#1174). */
  kind: 'extra' | 'one';
}

export function AddedToast({
  notice,
  onAnother,
  onUndo,
  onGone,
}: {
  notice: AddedNotice | null;
  onAnother: (rowKey: string) => void;
  onUndo: (rowKey: string) => void;
  onGone: () => void;
}) {
  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(onGone, ADDED_TOAST_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [notice, onGone]);

  // The live region stays mounted and empty: a screen reader announces what is added to it.
  return (
    <div className="pos-toasts is-sent is-added" role="status" data-testid="added-toast">
      {notice !== null && (
        <p className="pos-toast">
          {notice.text}
          <button
            type="button"
            className="pos-toast-action"
            onClick={() => {
              (notice.kind === 'one' ? onUndo : onAnother)(notice.rowKey);
            }}
          >
            {notice.kind === 'one' ? S.pos.item.undo : S.pos.item.anotherExtra}
          </button>
        </p>
      )}
    </div>
  );
}
