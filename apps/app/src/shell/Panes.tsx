import type { ReactNode } from 'react';

interface PanesProps {
  /** A narrow pane to choose from: sections, categories, open orders. */
  list?: ReactNode;
  /** What the screen is about. Always present. */
  main: ReactNode;
  /** A supporting pane: a ticket, totals, details of the selection. */
  aside?: ReactNode;
  /** Which pane a phone shows, where there is room for one. Usually decided by the route. */
  phone?: 'list' | 'main';
  listLabel?: string;
  asideLabel?: string;
}

/**
 * The body of a screen as one, two or three panes, by the width of the app:
 *
 *   phone             one pane: `main`, or `list` when `phone="list"`
 *   tablet portrait   two panes: list + main, or main + aside when there is no list
 *   tablet landscape  three panes: list + main + aside
 *   desktop           the same, wider
 *
 * Each pane scrolls by itself. The stylesheet does all of it (shell.css), so a screen gives
 * its panes once and is right at every size, including while a window is being resized.
 * What a pane hides on a phone is reached another way there: a route, or a `Sheet`.
 */
export function Panes({ list, main, aside, phone = 'main', listLabel, asideLabel }: PanesProps) {
  const classes = [
    'panes',
    list === undefined ? '' : 'has-list',
    aside === undefined ? '' : 'has-aside',
  ];
  return (
    <div className={classes.filter(Boolean).join(' ')} data-phone={phone}>
      {list !== undefined && (
        <section className="pane pane-list" aria-label={listLabel}>
          {list}
        </section>
      )}
      <div className="pane pane-main">{main}</div>
      {aside !== undefined && (
        <aside className="pane pane-aside" aria-label={asideLabel}>
          {aside}
        </aside>
      )}
    </div>
  );
}
