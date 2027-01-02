import { useEffect, useLayoutEffect, useRef } from 'react';
import { useSteadyWhilePressed } from '../../../lib/pressHold';
import { S } from '../../../strings';
import { narrowCounts } from './unitNote';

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
  kind: 'extra' | 'one' | 'repeat' | 'units';
  /** For "repeat": the rows of the copies. */
  rowKeys?: readonly string[];
  /**
   * TM-2317, for "units": the quick note just added for all the units of the line, and how many
   * units that is. The notice offers "Solo 2 · Solo 1" to narrow it.
   */
  whole?: { quick: string; units: number };
}

export function AddedToast({
  notice: latest,
  onAnother,
  onUndo,
  onUndoRepeat,
  onNarrow,
  onGone,
}: {
  notice: AddedNotice | null;
  onAnother: (rowKey: string) => void;
  onNarrow: (rowKey: string, quick: string, count: number, units: number) => void;
  onUndo: (rowKey: string) => void;
  onUndoRepeat: (rowKeys: readonly string[]) => void;
  onGone: () => void;
}) {
  // TM-1878: the notice (and the band it takes above the lines) comes when its save lands and goes
  // 5 s later, at no tap of the waiter's: while a pointer is pressed it waits for the press to end,
  // so a tap on a line or a button below never loses its release to the band.
  const notice = useSteadyWhilePressed(latest);
  const region = useRef<HTMLDivElement>(null);
  // #1287 round 9, #1439: one place for the notice, and it is never the menu. The menu keeps its
  // whole height (no dish is covered, none is cut, none moves while a finger is on its way to it);
  // the notice lies in the order's own chrome, one row high, in one of two places:
  //  - the order's lines (a tablet's ticket, a phone's open sheet): at the top of the list, which
  //    gives up that band (a top margin), so no line is under it;
  //  - a phone's closed sheet: over the bar ("3 artículos $245.00"), the same size as the bar, so
  //    nothing else on the screen moves or is covered (the bar's sums are back after 5 s).
  // Its text lets taps through; only "Deshacer" and "Otro extra" take them.
  useLayoutEffect(() => {
    const host = region.current;
    if (notice === null || host === null) return;
    const vars = ['--toast-left', '--toast-top', '--toast-width', '--toast-height'];
    // The list given a margin is kept, so it is the one that gets it back.
    const styled: { lines: HTMLElement | null } = { lines: null };
    const release = () => {
      styled.lines?.style.removeProperty('margin-top');
      styled.lines = null;
    };
    const place = () => {
      const lines = document.querySelector<HTMLElement>('.pos-ticket-scroll');
      const bar = document.querySelector<HTMLElement>('.pos-ticket-bar');
      if (styled.lines !== null && styled.lines !== lines) release();
      const listBox = lines?.getBoundingClientRect();
      const barBox = bar?.getBoundingClientRect();
      if (lines !== null && listBox !== undefined && listBox.width > 0 && listBox.height > 0) {
        // The notice's own height, from its row (the margin it asked for last time is not in it).
        const height = host.firstElementChild?.getBoundingClientRect().height ?? 0;
        const margin = Number.parseFloat(lines.style.marginTop) || 0;
        const top = listBox.top - margin;
        lines.style.setProperty('margin-top', `${String(Math.round(height + 8))}px`);
        styled.lines = lines;
        host.style.setProperty('--toast-left', `${String(Math.round(listBox.left + 8))}px`);
        host.style.setProperty('--toast-top', `${String(Math.round(top + 4))}px`);
        host.style.setProperty('--toast-width', `${String(Math.round(listBox.width - 16))}px`);
        host.style.removeProperty('--toast-height');
        host.dataset.at = 'top';
      } else if (barBox !== undefined && barBox.width > 0 && barBox.height > 0) {
        release();
        host.style.setProperty('--toast-left', `${String(Math.round(barBox.left))}px`);
        host.style.setProperty('--toast-top', `${String(Math.round(barBox.top))}px`);
        host.style.setProperty('--toast-width', `${String(Math.round(barBox.width))}px`);
        host.style.setProperty('--toast-height', `${String(Math.round(barBox.height))}px`);
        host.dataset.at = 'top';
      } else {
        // No order chrome to measure: the stylesheet's own corner stays.
        release();
        for (const name of vars) host.style.removeProperty(name);
        delete host.dataset.at;
      }
    };
    place();
    // Measured when it shows and again whenever the ticket or the window changes size (a turned
    // screen, a keyboard, the order panel growing) or the sheet opens or closes.
    window.addEventListener('resize', place);
    const ticket = document.querySelector('.pos-ticket');
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    if (ticket !== null) watch?.observe(ticket);
    const classes = typeof MutationObserver === 'undefined' ? null : new MutationObserver(place);
    if (ticket !== null) classes?.observe(ticket, { attributes: true, attributeFilter: ['class'] });
    return () => {
      window.removeEventListener('resize', place);
      watch?.disconnect();
      classes?.disconnect();
      release();
      for (const name of vars) host.style.removeProperty(name);
      delete host.dataset.at;
    };
  }, [notice]);

  // The notice in force now, which a held one may lag behind (TM-1878).
  const current = useRef(latest);
  current.current = latest;
  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(() => {
      // A newer notice that landed during a press is not this one's to take away: it shows once
      // the press ends and gets its own 5 s. One already taken away (null) needs nothing more.
      if (current.current === notice) onGone();
    }, ADDED_TOAST_MS);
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
          <span className="pos-toast-text" title={notice.text}>
            {notice.text}
          </span>
          {notice.kind === 'units' && notice.whole !== undefined ? (
            narrowCounts(notice.whole.units).map((count) => (
              <button
                key={count}
                type="button"
                className="pos-toast-action"
                onClick={() => {
                  if (notice.whole !== undefined) {
                    onNarrow(notice.rowKey, notice.whole.quick, count, notice.whole.units);
                  }
                }}
              >
                {S.pos.item.noteOnly(count)}
              </button>
            ))
          ) : (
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
          )}
        </p>
      )}
    </div>
  );
}
