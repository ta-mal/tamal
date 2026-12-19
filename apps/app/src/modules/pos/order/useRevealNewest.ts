import { useLayoutEffect, useRef } from 'react';
import type { TicketRow } from './lines';

/**
 * The key of the last row that is new or has more than before, or null. `before` is each row's
 * quantity on the last render; a ticket that was empty (the order still loading, or a first dish)
 * scrolls nothing: a loaded order shows from its top.
 */
export function newestRow(
  before: ReadonlyMap<string, string> | null,
  rows: readonly TicketRow[],
): string | null {
  if (before === null || before.size === 0) return null;
  let newest: string | null = null;
  for (const row of rows) {
    const was = before.get(row.key);
    if (was === undefined || Number(row.line.qty) > Number(was)) newest = row.key;
  }
  return newest;
}

/**
 * #1133: the ticket's lines scroll inside their panel, so a dish added below the fold could not
 * be seen. After a row appears or its quantity goes up, the newest such row scrolls into view
 * (only as far as needed: nothing moves when it already shows). The first render, and a row that
 * only changed state (sent, discounted), scroll nothing.
 *
 * Gives the ref for the scrolling list.
 */
export function useRevealNewest<T extends HTMLElement>(
  rows: readonly TicketRow[],
): React.RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const seen = useRef<Map<string, string> | null>(null);
  useLayoutEffect(() => {
    const before = seen.current;
    const now = new Map(rows.map((row) => [row.key, row.line.qty]));
    seen.current = now;
    const list = ref.current;
    if (before === null || list === null) return;
    const newest = newestRow(before, rows);
    if (newest === null) return;
    const el = [...list.querySelectorAll<HTMLElement>('[data-line-key]')].find(
      (li) => li.dataset.lineKey === newest,
    );
    if (el === undefined) return;
    // Only the list moves, never the page around it (on a phone the ticket sits below the menu,
    // and Cobrar must stay put, #953): scrollIntoView would scroll every ancestor too.
    const box = list.getBoundingClientRect();
    const at = el.getBoundingClientRect();
    if (at.bottom > box.bottom) list.scrollTop += at.bottom - box.bottom;
    if (at.top < box.top) list.scrollTop -= box.top - at.top;
  }, [rows]);
  return ref;
}
