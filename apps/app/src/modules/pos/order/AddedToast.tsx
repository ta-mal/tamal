import { useEffect, useLayoutEffect, useRef } from 'react';
import { S } from '../../../strings';

/** How long "Otro extra" stays offered (design 08 section 5.2, as the 5 s of "Deshacer"). */
export const ADDED_TOAST_MS = 5_000;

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
    // #1287: a phone's menu keeps scroll room at its foot (`orderPhone.css`), so the waiter can
    // scroll the last row clear of this toast; the padding is inside the pane's own box.
    // #1306 round 8: the notice lies over nothing. The pane gives up the band it takes (a bottom
    // margin on the pane, or a top padding on an open sheet's lines), so no dish and no line is
    // under it, only the pane's last row is scrolled instead of covered.
    const menuEl = menu as HTMLElement;
    // The sheet's lines are looked up at every placement (the sheet opens and closes while the
    // notice shows); the one given a margin is kept so it is the one that gets it back.
    const styled: { lines: HTMLElement | null } = { lines: null };
    const release = () => {
      menuEl.style.removeProperty('margin-bottom');
      styled.lines?.style.removeProperty('margin-top');
      styled.lines = null;
    };
    const place = () => {
      const sheetLines = document.querySelector<HTMLElement>(
        '.pos-ticket.is-open .pos-ticket-scroll',
      );
      if (styled.lines !== null && styled.lines !== sheetLines) {
        styled.lines.style.removeProperty('margin-top');
        styled.lines = null;
      }
      if (sheetLines !== null) menuEl.style.removeProperty('margin-bottom');
      const margin = Number.parseFloat(menuEl.style.marginBottom) || 0;
      const rect = menu.getBoundingClientRect();
      const pane = {
        left: rect.left,
        width: rect.width,
        height: rect.height,
        // The pane's own foot, before it gave the band up.
        bottom: rect.bottom + margin,
      };
      // A pane with no size (hidden) gives no place: the stylesheet's own corner stays.
      if (pane.width === 0 || pane.height === 0) {
        for (const name of ['--toast-left', '--toast-bottom', '--toast-width']) {
          host.style.removeProperty(name);
        }
        delete host.dataset.at;
        return;
      }
      host.style.setProperty('--toast-left', `${String(Math.round(pane.left + 8))}px`);
      host.style.setProperty(
        '--toast-bottom',
        `${String(Math.round(document.documentElement.clientHeight - pane.bottom + 4))}px`,
      );
      host.style.setProperty('--toast-width', `${String(Math.round(pane.width - 16))}px`);
      // #1306, #1287: the notice never lies over what was just tapped or over the order's sums.
      // An open order sheet (a phone) takes it at the top of its lines; a dish whose tile is where
      // the bottom edge would put it moves the notice to the top of the dishes.
      const height = host.firstElementChild?.getBoundingClientRect().height ?? 0;
      const lines = sheetLines;
      let top: number | null = null;
      if (lines !== null) {
        const margin = Number.parseFloat(lines.style.marginTop) || 0;
        const box = lines.getBoundingClientRect();
        top = box.top - margin + 4;
        lines.style.setProperty('margin-top', `${String(Math.round(height + 8))}px`);
        styled.lines = lines;
        host.style.setProperty('--toast-left', `${String(Math.round(box.left + 8))}px`);
        host.style.setProperty('--toast-width', `${String(Math.round(box.width - 16))}px`);
      } else if (height > 0) {
        menuEl.style.setProperty('margin-bottom', `${String(Math.round(height + 8))}px`);
      }
      if (top === null) {
        delete host.dataset.at;
      } else {
        host.dataset.at = 'top';
        host.style.setProperty('--toast-top', `${String(Math.round(top))}px`);
      }
    };
    place();
    window.addEventListener('resize', place);
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    watch?.observe(menu);
    // The order sheet of a phone opening or closing while the notice shows moves its place.
    const sheet = document.querySelector('.pos-ticket');
    const classes = typeof MutationObserver === 'undefined' ? null : new MutationObserver(place);
    if (sheet !== null) classes?.observe(sheet, { attributes: true, attributeFilter: ['class'] });
    return () => {
      window.removeEventListener('resize', place);
      watch?.disconnect();
      classes?.disconnect();
      release();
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
