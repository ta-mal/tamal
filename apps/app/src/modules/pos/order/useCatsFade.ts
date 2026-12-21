import { type RefObject, useEffect, useState } from 'react';

/**
 * The category tabs scroll sideways; a tab cut at the edge with nothing to say so looks like
 * clipped words (#1263). While there is more to the right, the row gets `data-more`, which fades
 * its right edge (orderFit.css); and the chosen tab is brought into view, whole, when it changes.
 */
export function useCatsFade(row: RefObject<HTMLElement | null>, chosen: string): boolean {
  // #1284: true while tabs are cut at the right; the menu draws an arrow button then.
  const [hasMore, setHasMore] = useState(false);
  useEffect(() => {
    const el = row.current;
    if (el === null) return;
    const update = () => {
      const more = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
      if (more) el.setAttribute('data-more', '');
      else el.removeAttribute('data-more');
      setHasMore(more);
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    watch?.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      watch?.disconnect();
    };
  }, [row, chosen]);
  useEffect(() => {
    const el = row.current;
    if (el === null) return;
    const tab = el.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (tab === null) return;
    // Scrolls the row itself, never the page: a tab left of the window or cut at its right edge.
    const left = tab.offsetLeft - el.offsetLeft;
    if (left < el.scrollLeft) el.scrollLeft = Math.max(0, left - 8);
    else if (left + tab.offsetWidth > el.scrollLeft + el.clientWidth) {
      el.scrollLeft = left + tab.offsetWidth - el.clientWidth + 8;
    }
  }, [row, chosen]);
  return hasMore;
}
