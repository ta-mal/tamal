import { type RefObject, useLayoutEffect, useState } from 'react';
import { maxTabRows, rowCount, scrollEdges, scrollLeftFor, SHORT_WINDOW } from './catsRow';

export interface CatsState {
  /** TM-2211: the row scrolls sideways (a phone, or a tablet whose tabs need over two rows). */
  scrolling: boolean;
  /** Tabs are cut at the left edge: the left arrow and fade show. */
  before: boolean;
  /** Tabs are cut at the right edge: the right arrow and fade show (#1284). */
  more: boolean;
}

const WRAPPED: CatsState = { scrolling: false, before: false, more: false };

/**
 * The category tabs (#1263, #1284, TM-2211). A tablet shows every tab, wrapped into at most two
 * rows (one in a window 800 px tall or less). When they need more, or on a phone, the row scrolls: `data-scroll` on the row (orderFit.css)
 * says so, `data-before` / `data-more` fade the edge that has more behind it, and the chosen tab
 * is brought into view, whole, when it changes. `chosen` and `tabsKey` rebuild the measure.
 */
export function useCatsFade(
  row: RefObject<HTMLElement | null>,
  chosen: string,
  tabsKey: string,
): CatsState {
  const [state, setState] = useState<CatsState>(WRAPPED);
  useLayoutEffect(() => {
    const el = row.current;
    if (el === null) return;
    const edges = (scrolling: boolean): CatsState => {
      if (!scrolling) return WRAPPED;
      return { scrolling, ...scrollEdges(el) };
    };
    const show = (next: CatsState) => {
      el.toggleAttribute('data-before', next.before);
      el.toggleAttribute('data-more', next.more);
      setState((was) =>
        was.scrolling === next.scrolling && was.before === next.before && was.more === next.more
          ? was
          : next,
      );
    };
    // A short window (a 1024 x 768 tablet) cannot spare a second row of tabs: the menu keeps two
    // whole rows of dishes, so the tabs scroll with "Todas" instead of wrapping.
    const short: Pick<MediaQueryList, 'matches'> &
      Partial<Pick<MediaQueryList, 'addEventListener' | 'removeEventListener'>> =
      typeof window.matchMedia === 'function'
        ? window.matchMedia(`(max-height: ${String(SHORT_WINDOW)}px)`)
        : { matches: false };
    const measure = () => {
      // Measured wrapped, so the answer never depends on the mode the row is in now. The "Todas"
      // chip is not a tab: it exists only once the row scrolls.
      const kept = el.scrollLeft;
      el.removeAttribute('data-scroll');
      const tops = [...el.querySelectorAll<HTMLElement>('.pos-chip:not([data-tab="all"])')].map(
        (chip) => chip.offsetTop,
      );
      const tooTall = rowCount(tops) > maxTabRows(short.matches);
      const wide = el.scrollWidth - el.clientWidth > 2;
      const scrolling = tooTall || wide;
      el.toggleAttribute('data-scroll', scrolling);
      // A wrapped row clamps its scroll to 0; a scrolling one keeps where it was.
      if (scrolling) el.scrollLeft = kept;
      show(edges(scrolling));
    };
    measure();
    // A window turned short (or tall) changes how many rows of tabs it can spare.
    short.addEventListener?.('change', measure);
    const onScroll = () => {
      show(edges(el.hasAttribute('data-scroll')));
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    // Watches the bar, not the row: an arrow appearing narrows the row, and measuring then would
    // cut a smooth slide short. Only a change of the bar's own width measures again.
    const bar = el.parentElement ?? el;
    let width = bar.clientWidth;
    const watch =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            if (bar.clientWidth === width) return;
            width = bar.clientWidth;
            measure();
          });
    watch?.observe(bar);
    return () => {
      el.removeEventListener('scroll', onScroll);
      short.removeEventListener?.('change', measure);
      watch?.disconnect();
    };
  }, [row, chosen, tabsKey]);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el?.hasAttribute('data-scroll')) return;
    const tab = el.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (tab === null) return;
    // Scrolls the row itself, never the page.
    const to = scrollLeftFor({
      scrollLeft: el.scrollLeft,
      clientWidth: el.clientWidth,
      tabLeft: tab.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft,
      tabWidth: tab.offsetWidth,
    });
    if (to !== null) el.scrollLeft = to;
  }, [row, chosen, state.scrolling]);
  return state;
}
