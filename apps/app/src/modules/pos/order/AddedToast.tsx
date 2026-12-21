import { useEffect, useLayoutEffect, useRef } from 'react';
import { S } from '../../../strings';

/** How long "Otro extra" stays offered (design 08 section 5.2, as the 5 s of "Deshacer"). */
export const ADDED_TOAST_MS = 5_000;
/** The strip under the menu that the notice takes while it shows: its 44 px button, padding, air. */
const TOAST_ROOM = 72;
/** Under this much room the strip is not worth taking (the toast needs its 44 px button). */
const TOAST_FIT = 56;
/** The menu's own minimum height on a phone (`order.css`): it never gives up more than that. */
const MENU_MIN = 160;

/** "Gringa + queso en el pedido", with the way to add another extra to that same line. */
export interface AddedNotice {
  /** The ticket row the dish landed on. */
  rowKey: string;
  text: string;
  /**
   * "extra": offers "Otro extra". "one": a face tap, offers "Deshacer" (#1174). "repeat": a
   * round repeated (#1241), "Deshacer" takes off all its copies (`rowKeys`).
   */
  kind: 'extra' | 'one' | 'repeat';
  /** For "repeat": the rows of the copies. */
  rowKeys?: readonly string[];
}

export function AddedToast({
  notice,
  onAnother,
  onUndo,
  onUndoRepeat,
  onGone,
}: {
  notice: AddedNotice | null;
  onAnother: (rowKey: string) => void;
  onUndo: (rowKey: string) => void;
  onUndoRepeat: (rowKeys: readonly string[]) => void;
  onGone: () => void;
}) {
  const region = useRef<HTMLDivElement>(null);

  // #1218: the notice sits on the bottom edge of the menu, over no control: the search, the
  // categories, the head and the order are all outside it, on a phone and a tablet alike. Its
  // text lets taps through; only "Deshacer" and "Otro extra" take them.
  useLayoutEffect(() => {
    const host = region.current;
    const menu = document.querySelector('.pos-order .pos-menu');
    if (notice === null || host === null || menu === null) return;
    // Measured when it shows and again whenever the pane or the window changes size (a turned
    // screen, a keyboard, the order panel growing), so it never lingers where the pane was.
    // #1287: the toast has a strip of its own under the menu. The pane gives up its last
    // `TOAST_ROOM` px while the notice shows, so the toast covers no dish the waiter is tapping
    // (the dishes above do not move: only the bottom of the pane is cut).
    // A short screen keeps the menu its minimum (`MENU_MIN` px): the strip is only as tall as
    // that leaves, and none at all under the toast's own height (the toast then lies over the
    // menu's foot, as before), so the order's panel never starts to scroll because of it.
    const before = menu.getBoundingClientRect().height;
    const spare = Math.floor(before - MENU_MIN);
    let room = spare >= TOAST_FIT ? Math.min(TOAST_ROOM, spare) : 0;
    if (menu instanceof HTMLElement && room > 0) {
      menu.style.marginBlockEnd = `${String(room)}px`;
    }
    const place = () => {
      // The strip must not make the panel scroll (the ticket's foot stays in view): whenever it
      // does, it is given back and the toast lies over the menu's foot, as before.
      const panel = menu.closest('.panel');
      if (
        room > 0 &&
        menu instanceof HTMLElement &&
        panel instanceof HTMLElement &&
        panel.scrollHeight - panel.clientHeight > 1
      ) {
        menu.style.removeProperty('margin-block-end');
        room = 0;
      }
      const rect = menu.getBoundingClientRect();
      const pane = {
        left: rect.left,
        width: rect.width,
        height: rect.height,
        bottom: rect.bottom + room,
      };
      // A pane with no size (hidden) gives no place: the stylesheet's own corner stays.
      if (pane.width === 0 || pane.height === 0) {
        for (const name of ['--toast-left', '--toast-bottom', '--toast-width']) {
          host.style.removeProperty(name);
        }
        return;
      }
      host.style.setProperty('--toast-left', `${String(Math.round(pane.left + 8))}px`);
      host.style.setProperty(
        '--toast-bottom',
        `${String(Math.round(document.documentElement.clientHeight - pane.bottom + 4))}px`,
      );
      host.style.setProperty('--toast-width', `${String(Math.round(pane.width - 16))}px`);
    };
    place();
    window.addEventListener('resize', place);
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    watch?.observe(menu);
    return () => {
      window.removeEventListener('resize', place);
      watch?.disconnect();
      if (menu instanceof HTMLElement) menu.style.removeProperty('margin-block-end');
    };
  }, [notice]);

  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(onGone, ADDED_TOAST_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [notice, onGone]);

  // The live region stays mounted and empty: a screen reader announces what is added to it.
  return (
    <div
      ref={region}
      className="pos-toasts is-sent is-added"
      role="status"
      data-testid="added-toast"
    >
      {notice !== null && (
        <p className="pos-toast">
          {notice.text}
          <button
            type="button"
            className="pos-toast-action"
            onClick={() => {
              if (notice.kind === 'repeat') onUndoRepeat(notice.rowKeys ?? []);
              else (notice.kind === 'one' ? onUndo : onAnother)(notice.rowKey);
            }}
          >
            {notice.kind === 'extra' ? S.pos.item.anotherExtra : S.pos.item.undo}
          </button>
        </p>
      )}
    </div>
  );
}
