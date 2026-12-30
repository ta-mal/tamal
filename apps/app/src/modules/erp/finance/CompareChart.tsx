import { type CSSProperties, useId, useState } from 'react';
import { compactPesos, goalProgress, shortfall } from './goals';
import type { ChartUnit, CompareBar } from './periods';
import { ChartHead } from './SummaryBlocks';
import { pesos } from './summary';
import { SUMMARY_ES as T } from './summaryStrings';

const ARROW = { up: '▲', down: '▼', same: '■' } as const;

/** "$1.04M", "$840k": short enough for a column. */
const short = (c: number): string => {
  const abs = Math.abs(c);
  const text = abs >= 100_000_000 ? `$${(abs / 100_000_000).toFixed(2)}M` : compactPesos(abs);
  return c < 0 ? `−${text}` : text;
};
const full = (c: number): string => (c < 0 ? `−${pesos(-c)}` : pesos(c));

function changeOf(now: number, past: number | null) {
  if (past === null || past === 0) return null;
  const tenths = Math.round(((now - past) * 1000) / Math.abs(past));
  const direction = tenths > 0 ? 'up' : tenths < 0 ? 'down' : 'same';
  return { direction, pct: `${(Math.abs(tenths) / 10).toFixed(1)}%` } as const;
}

/**
 * The chart of a year, of chosen dates, or of any comparison but the previous period (#1373): one
 * bar per day, week or month, with the compared one beside it. Up to 13 bars each says its figure
 * and change under it; with more, only every few is named, and the best and worst are said below.
 */
export function CompareChart({
  bars,
  unit,
  heads,
  profitCompares = true,
  goals,
  today,
}: {
  bars: readonly CompareBar[];
  unit: ChartUnit;
  /** What the compared and the current bars are called; null without a compared period. */
  heads: { current: string; previous: string } | null;
  /** False when the compared period has no profit to draw (no costs). */
  profitCompares?: boolean;
  /** Each bar's sales goal (by day, Semana and Mes only). */
  goals?: readonly (number | null)[] | undefined;
  /** The business day still open. */
  today: string;
}) {
  const id = useId();
  const [view, setView] = useState<'sales' | 'profit'>('sales');
  const compares = heads !== null && (view === 'sales' || profitCompares);
  const columns = bars.map((b) => ({
    ...b,
    value: b[view],
    past: compares ? (view === 'sales' ? b.pastSales : b.pastProfit) : null,
  }));
  const goalAt = view === 'sales' ? bars.map((_, i) => goals?.[i] ?? null) : [];
  const progress = goalProgress(
    bars.map((b, i) => ({ sales: b.sales, goal: goalAt[i] ?? null, today: b.date === today })),
  );
  // a month's thin columns get the summary line only, as in the plain chart
  const lines = bars.length <= 7;
  const all = columns.flatMap((c) => [c.value, c.past ?? 0]);
  // the goal fits the scale even when it is above every bar
  const goalTop = lines ? Math.max(0, ...goalAt.map((g) => g ?? 0)) : 0;
  // every bar grows up from the same line; a loss has its own colour and its minus sign
  const span = Math.max(1, goalTop, ...all.map(Math.abs));
  const dense = columns.length > 13;
  const every = dense ? Math.ceil(columns.length / 7) : 1;
  const [first] = columns;
  if (first === undefined) return null;
  const best = columns.reduce((x, c) => (c.value > x.value ? c : x), first);
  const worst = columns.reduce((x, c) => (c.value < x.value ? c : x), first);
  const title = `${id}-title`;
  const said = (c: (typeof columns)[number]): string => {
    const change = changeOf(c.value, c.past);
    const parts = [`${c.label}: ${full(c.value)}`];
    if (c.past !== null && heads !== null) parts.push(`${heads.previous}: ${full(c.past)}`);
    if (change !== null && change.direction !== 'same') {
      parts.push(`${T.moved[change.direction]} ${change.pct}`);
    }
    return parts.join(', ');
  };
  return (
    <section className="finance-chart card card-glass" aria-labelledby={title} data-view={view}>
      <ChartHead
        id={title}
        title={`${T.chart.what[view]} por ${T.chart.by[unit]}`}
        view={view}
        onView={setView}
      />
      {!lines && progress !== null && (
        <p className="finance-goals-line" data-testid="chart-goals">
          {T.goals.progress(progress.reached, progress.days, progress.pct)}
        </p>
      )}
      {compares && (
        <p className="finance-cmp-key" data-testid="chart-key">
          <span>
            <i className="is-past" aria-hidden="true" />
            {heads.previous}
          </span>
          <span>
            <i className="is-now" aria-hidden="true" />
            {heads.current}
          </span>
          {goalTop > 0 && (
            <span>
              <i className="is-goal" aria-hidden="true" />
              {T.goals.dayLine}
            </span>
          )}
        </p>
      )}
      <ul className="finance-sr" data-testid="chart-days">
        {columns.map((c) => (
          <li key={c.date}>{said(c)}</li>
        ))}
      </ul>
      <div
        className={['finance-cmp', dense && 'is-dense', columns.length > 7 && 'is-many']
          .filter(Boolean)
          .join(' ')}
        aria-hidden="true"
        data-testid="chart-bars"
      >
        {columns.map((c, i) => {
          const change = changeOf(c.value, c.past);
          const goal = lines ? (goalAt[i] ?? null) : null;
          const bar = (value: number, kind: 'past' | 'now') => (
            <span
              className={`finance-cmp-fill is-${kind}${value < 0 ? ' is-neg' : ''}`}
              style={{ '--h': Math.abs(value) / span } as CSSProperties}
            />
          );
          return (
            <div key={c.date} className="finance-cmp-col" title={said(c)} data-date={c.date}>
              <span className="finance-cmp-plot">
                {c.past !== null && bar(c.past, 'past')}
                {bar(c.value, 'now')}
                {goal !== null && (
                  <span
                    className={`finance-cmp-goal${shortfall(c.value, goal) === 0 ? ' is-met' : ''}`}
                    style={{ '--g': goal / span } as CSSProperties}
                  />
                )}
              </span>
              <span className="finance-cmp-label">{i % every === 0 ? c.label : ''}</span>
              {!dense && (
                <>
                  <span className={`finance-cmp-value mono${c.value < 0 ? ' is-loss-value' : ''}`}>
                    {short(c.value)}
                  </span>
                  {change !== null && (
                    <span className="finance-cmp-change">
                      {ARROW[change.direction]} {change.pct}
                    </span>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
      <p
        className={dense ? 'finance-chart-legend' : 'finance-chart-legend is-week'}
        data-testid="chart-legend"
      >
        <span>
          {T.chart.best}: {best.label} · <span className="mono">{full(best.value)}</span>
        </span>
        <span>
          {T.chart.worst}: {worst.label} ·{' '}
          <span className={worst.value < 0 ? 'mono is-loss-value' : 'mono'}>
            {full(worst.value)}
          </span>
        </span>
      </p>
    </section>
  );
}
