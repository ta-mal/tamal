/**
 * TM-2211: the arithmetic of the category tabs. A tablet shows every tab, wrapped into at most
 * MAX_TAB_ROWS rows (one when the window is short); past that, and on a phone, the row scrolls
 * sideways with an arrow at each end that has more behind it, and "Todas" reaches any tab.
 */

/** The most rows of tabs a tablet shows before the row scrolls like a phone's. */
export const MAX_TAB_ROWS = 2;

/**
 * A window this short (px) or less cannot spare a second row of tabs: the menu keeps two whole
 * rows of dishes (ERMO 2026-12-20), which a 1024 x 768 tablet only has with one row of tabs.
 */
export const SHORT_WINDOW = 800;

/** The most rows of tabs that fit without costing the menu its two rows of dishes. */
export function maxTabRows(short: boolean): number {
  return short ? 1 : MAX_TAB_ROWS;
}

/** Two tabs whose tops differ by less than this (px) are on the same row. */
const SAME_ROW = 4;
/** A scroll position this close (px) to an edge counts as at the edge. */
const EDGE = 2;
/** The room (px) left between the chosen tab and the edge it was scrolled to. */
const MARGIN = 8;

/** How many rows the tabs sit in, from the top (px) of each one. */
export function rowCount(tops: readonly number[]): number {
  const sorted = [...tops].sort((a, b) => a - b);
  let rows = 0;
  let last = Number.NEGATIVE_INFINITY;
  for (const top of sorted) {
    if (top - last >= SAME_ROW) rows += 1;
    last = top;
  }
  return rows;
}

export interface RowMetrics {
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
}

/** Whether the row has more tabs behind its left edge and past its right edge. */
export function scrollEdges(row: RowMetrics): { before: boolean; more: boolean } {
  return {
    before: row.scrollLeft > EDGE,
    more: row.scrollWidth - row.clientWidth - row.scrollLeft > EDGE,
  };
}

/** Where the row scrolls to so the chosen tab is whole, or null when it already is. */
export function scrollLeftFor(spot: {
  scrollLeft: number;
  clientWidth: number;
  tabLeft: number;
  tabWidth: number;
}): number | null {
  if (spot.tabLeft < spot.scrollLeft) return Math.max(0, spot.tabLeft - MARGIN);
  if (spot.tabLeft + spot.tabWidth > spot.scrollLeft + spot.clientWidth) {
    return spot.tabLeft + spot.tabWidth - spot.clientWidth + MARGIN;
  }
  return null;
}
