import { useLayoutEffect, useRef } from 'react';
import type { TicketRow } from './lines';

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
    let newest: string | null = null;
    for (const row of rows) {
      const was = before.get(row.key);
      if (was === undefined || Number(row.line.qty) > Number(was)) newest = row.key;
    }
    if (newest === null) return;
    const el = [...list.querySelectorAll<HTMLElement>('[data-line-key]')].find(
      (li) => li.dataset.lineKey === newest,
    );
    el?.scrollIntoView({ block: 'nearest' });
  }, [rows]);
  return ref;
}
