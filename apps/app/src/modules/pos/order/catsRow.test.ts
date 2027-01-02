import { describe, expect, it } from 'vitest';
import { MAX_TAB_ROWS, maxTabRows, rowCount, scrollEdges, scrollLeftFor } from './catsRow';

/** TM-2211: with a big menu every category tab is one tap away. A tablet wraps the tabs into at
 * most two rows; past that, and on a phone, the row scrolls with arrows at both ends. */

describe('how many rows the tabs wrap into', () => {
  it('counts one row when every tab sits at the same height', () => {
    expect(rowCount([0, 0, 0, 1])).toBe(1);
  });

  it('counts a second row when some tabs sit lower', () => {
    expect(rowCount([0, 0, 0, 56, 56])).toBe(2);
  });

  it('does not count a pixel of rounding as a new row', () => {
    expect(rowCount([0, 0.4, 56, 56.6])).toBe(2);
  });

  it('counts a third row, which is more than a tablet shows', () => {
    expect(rowCount([0, 56, 112])).toBeGreaterThan(MAX_TAB_ROWS);
  });

  it('counts no rows for no tabs', () => {
    expect(rowCount([])).toBe(0);
  });
});

describe('how many rows a window can spare for the tabs', () => {
  it('spares two rows in a tall window', () => {
    expect(maxTabRows(false)).toBe(MAX_TAB_ROWS);
  });

  it('spares one row in a short window, so the menu keeps two rows of dishes', () => {
    expect(maxTabRows(true)).toBe(1);
  });

  it('counts a second row as too many in a short window', () => {
    expect(rowCount([0, 0, 56])).toBeGreaterThan(maxTabRows(true));
    expect(rowCount([0, 0, 56])).toBeLessThanOrEqual(maxTabRows(false));
  });
});

describe('which way the row has more tabs', () => {
  it('has more only to the right at the start', () => {
    expect(scrollEdges({ scrollLeft: 0, clientWidth: 300, scrollWidth: 900 })).toEqual({
      before: false,
      more: true,
    });
  });

  it('has more both ways in the middle', () => {
    expect(scrollEdges({ scrollLeft: 200, clientWidth: 300, scrollWidth: 900 })).toEqual({
      before: true,
      more: true,
    });
  });

  it('has more only to the left at the end', () => {
    expect(scrollEdges({ scrollLeft: 600, clientWidth: 300, scrollWidth: 900 })).toEqual({
      before: true,
      more: false,
    });
  });

  it('has nothing either way when every tab fits', () => {
    expect(scrollEdges({ scrollLeft: 0, clientWidth: 300, scrollWidth: 300 })).toEqual({
      before: false,
      more: false,
    });
  });

  it('ignores a pixel of rounding at either edge', () => {
    expect(scrollEdges({ scrollLeft: 1, clientWidth: 300, scrollWidth: 301 })).toEqual({
      before: false,
      more: false,
    });
  });
});

describe('where the row scrolls to show the chosen tab', () => {
  const view = { scrollLeft: 100, clientWidth: 300 };

  it('stays put when the tab is whole in the window', () => {
    expect(scrollLeftFor({ ...view, tabLeft: 150, tabWidth: 100 })).toBeNull();
  });

  it('scrolls back for a tab cut at the left, with a margin', () => {
    expect(scrollLeftFor({ ...view, tabLeft: 40, tabWidth: 100 })).toBe(32);
  });

  it('never scrolls below zero', () => {
    expect(scrollLeftFor({ ...view, tabLeft: 4, tabWidth: 100 })).toBe(0);
  });

  it('scrolls forward for a tab cut at the right, with a margin', () => {
    expect(scrollLeftFor({ ...view, tabLeft: 350, tabWidth: 100 })).toBe(158);
  });
});
