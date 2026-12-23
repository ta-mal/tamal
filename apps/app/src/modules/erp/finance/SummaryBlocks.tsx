import { type CSSProperties, useId, useState } from 'react';
import {
  type DayBar,
  isLoss,
  type MissingItem,
  percentOf,
  type ShortPeriod,
  pesos,
  type SalesSplit,
} from './summary';
import { compactPesos, goalProgress, shortfall } from './goals';
import type { Gap } from './periods';
import { SUMMARY_ES as T } from './summaryStrings';

/** The chart's title with its Ventas | Utilidad switch. */
export function ChartHead({
  id,
  title,
  view,
  onView,
}: {
  id: string;
  title: string;
  view: 'sales' | 'profit';
  onView: (view: 'sales' | 'profit') => void;
}) {
  return (
    <div className="finance-chart-head">
      <p id={id} className="finance-block-title">
        {title}
      </p>
      <div role="group" aria-label={T.chart.switch} className="finance-switch">
        {(['sales', 'profit'] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => {
              onView(v);
            }}
          >
            {T.chart.views[v]}
          </button>
        ))}
      </div>
    </div>
  );
}

const WEEKDAY = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const short = (date: string): string => {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return `${SHORT[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? ''} ${d}`;
};
const spoken = (date: string): string => {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return `${WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? ''} ${d}`;
};

/** A square's colour by what the sentence is about, as the B sketch: payroll, recipes, the rest. */
const kindOf = (text: string): string =>
  /nómina/i.test(text) ? 'payroll' : /receta/i.test(text) ? 'recipe' : 'other';

/**
 * "Para revisar" (option B): a card of rows with a count; amber only where something is to be
 * recorded ("Capturar ›" opens Gastos y nómina), never loss red. A row with nowhere to go has no
 * arrow.
 */
export function Missing({
  items,
  onOpen,
}: {
  items: readonly MissingItem[];
  /** Opens Finanzas › Gastos y nómina; absent when the person cannot open it. */
  onOpen: ((section: 'expenses') => void) | undefined;
}) {
  const id = useId();
  if (items.length === 0) return null;
  return (
    <section className="finance-missing card card-glass" aria-labelledby={id}>
      <div className="finance-missing-head">
        {/* not a heading: El mes shows this card under its own h3/h4 */}
        <p id={id} className="finance-missing-title">
          {T.missing.title}
        </p>
        <span className="finance-missing-count">
          <span aria-hidden="true">{items.length}</span>
          <span className="sr-only">{T.missing.count(items.length)}</span>
        </span>
      </div>
      <ul>
        {items.map((m, i) => {
          const action = m.to !== null && onOpen !== undefined;
          return (
            <li key={i} className={action ? 'is-action' : undefined}>
              <span className={`finance-missing-dot kind-${kindOf(m.text)}`} aria-hidden="true" />
              <span className="finance-missing-text">{m.text}</span>
              {action && (
                <button
                  type="button"
                  className="finance-missing-link"
                  aria-label={`${T.missing.open}: ${m.text}`}
                  onClick={() => {
                    onOpen('expenses');
                  }}
                >
                  {T.missing.open} ›
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * One bar per business day: net sales or net profit, by the switch (it opens on sales). A negative
 * profit goes below a zero line (a neutral tone: the loss red is for pesos lost, only in the value
 * text); a day that has not come is an empty place. The values are in the list for a screen reader
 * and show on hover; today's, the best and the worst always show.
 * shortcut: the bars rise when mounted, not when scrolled into view; upgrade with an observer.
 */
export function DayChart({
  bars,
  period,
  goals,
}: {
  bars: readonly DayBar[];
  period: ShortPeriod;
  /** Each bar's sales goal, null without one; absent when the goals did not load. */
  goals?: readonly (number | null)[] | undefined;
}) {
  const id = useId();
  const [view, setView] = useState<'sales' | 'profit'>('sales');
  const days = bars.flatMap((b) => {
    const value = b[view];
    return value === null ? [] : [{ ...b, value }];
  });
  const [first] = days;
  if (first === undefined) return null;
  // goals are about sales: the profit view has none
  const goalAt = view === 'sales' ? bars.map((_, i) => goals?.[i] ?? null) : [];
  const hasGoals = goalAt.some((g) => g !== null);
  // shortcut: a month's thin bars get the summary line only, no line or mark per day; a week has
  // both on its bars, so it needs no summary
  const lines = hasGoals && period === 'week';
  const progress = goalProgress(
    bars.map((b, i) => ({ sales: b.sales, goal: goalAt[i] ?? null, today: b.today })),
  );
  // the goal fits the scale even when it is above every bar
  const up = Math.max(0, ...days.map((b) => b.value), ...(lines ? goalAt.map((g) => g ?? 0) : []));
  const down = Math.max(0, ...days.map((b) => -b.value));
  const span = up + down || 1;
  // the best and the worst day show their value too, not only today
  const best = days.reduce((x, b) => (b.value > x.value ? b : x), first);
  const worst = days.reduce((x, b) => (b.value < x.value ? b : x), first);
  const shown = new Set([best.date, worst.date]);
  const title = `${id}-title`;
  // a month's bars are thinner than a value: the values go in one line under the chart instead
  const month = period === 'month';
  const today = days.find((b) => b.today);
  const signed = (c: number) => (c < 0 ? `−${pesos(-c)}` : pesos(c));
  const tone = (c: number) => (c < 0 ? 'mono is-loss-value' : 'mono');
  return (
    <section className="finance-chart card card-glass" aria-labelledby={title}>
      <ChartHead id={title} title={T.chart.title[view]} view={view} onView={setView} />
      {hasGoals && !lines && progress !== null && (
        <p className="finance-goals-line" data-testid="chart-goals">
          {T.goals.progress(progress.reached, progress.days, progress.pct)}
        </p>
      )}
      <ul className="finance-sr" data-testid="chart-days">
        {days.map((b) => {
          const goal = goalAt[bars.findIndex((x) => x.date === b.date)] ?? null;
          const said = T.chart.bar(
            spoken(b.date),
            b.value < 0 ? T.chart.lost(pesos(-b.value)) : pesos(b.value),
          );
          const lacked = goal === null ? 0 : shortfall(b.value, goal);
          return (
            <li key={b.date}>
              {goal === null
                ? said
                : `${said}, ${
                    lacked === 0
                      ? T.chart.goalMet
                      : b.today
                        ? T.chart.goalGoing(pesos(goal))
                        : T.chart.goalShort(pesos(lacked))
                  }`}
            </li>
          );
        })}
      </ul>
      <div
        className={['finance-bars', month && 'is-month', lines && 'has-goals']
          .filter(Boolean)
          .join(' ')}
        aria-hidden="true"
        data-testid="chart-bars"
        style={{ '--up': up / span, '--down': down / span } as CSSProperties}
      >
        {bars.map((b, i) => {
          const value = b[view];
          const cls = ['finance-bar', b.today && 'is-today', (value ?? 0) < 0 && 'is-neg'];
          if (b.today || shown.has(b.date)) cls.push('is-shown');
          const goal = lines ? (goalAt[i] ?? null) : null;
          const lacked = goal === null || value === null ? null : shortfall(value, goal);
          if (lacked === 0) cls.push('is-met');
          return (
            <div
              key={b.date}
              className={cls.filter(Boolean).join(' ')}
              data-date={b.date}
              data-value={value ?? undefined}
              data-goal={goal ?? undefined}
              style={
                {
                  '--i': i,
                  '--h': Math.abs(value ?? 0) / span,
                  '--g': (goal ?? 0) / span,
                } as CSSProperties
              }
            >
              {value !== null && (
                <>
                  {/* a month's bars are thin: the hover tip names the day too */}
                  <span className="finance-bar-value mono">
                    {month ? `${short(b.date)} · ${signed(value)}` : signed(value)}
                  </span>
                  <span className="finance-bar-fill" />
                </>
              )}
              {goal !== null && <span className="finance-bar-goal" />}
              <span className="finance-bar-day">{b.label}</span>
              {lacked === 0 && <span className="finance-bar-mark">{T.chart.met}</span>}
              {/* today is still open: how it goes, not what it lacks (#1388) */}
              {lacked !== null && lacked > 0 && b.today && goal !== null && (
                <span className="finance-bar-mark">
                  <span className="finance-wide">
                    {T.chart.going} <span className="mono">{pesos(value ?? 0)}</span>
                  </span>
                  <span className="finance-wide">
                    {T.chart.of} <span className="mono">{pesos(goal)}</span>
                  </span>
                  {/* a phone's column has no room for both amounts; today's is under the chart */}
                  <span className="finance-narrow">{T.chart.going}</span>
                  <span className="mono finance-narrow">
                    {Math.floor(((value ?? 0) * 100) / goal)}%
                  </span>
                </span>
              )}
              {lacked !== null && lacked > 0 && !b.today && (
                <span className="finance-bar-mark">
                  {T.chart.short} <span className="mono finance-wide">{pesos(lacked)}</span>
                  <span className="mono finance-narrow">{compactPesos(lacked)}</span>
                </span>
              )}
            </div>
          );
        })}
      </div>
      {/* a week shows this only on a phone, where a value over a bar covers its neighbour */}
      {period !== 'day' && (
        <p
          className={month ? 'finance-chart-legend' : 'finance-chart-legend is-week'}
          data-testid="chart-legend"
        >
          <span>
            Mejor: {short(best.date)} · <span className="mono">{signed(best.value)}</span>
          </span>
          <span>
            Peor: {short(worst.date)} ·{' '}
            <span className={tone(worst.value)}>{signed(worst.value)}</span>
          </span>
          {today && (
            <span className="is-today">
              Hoy: <span className={tone(today.value)}>{signed(today.value)}</span>
            </span>
          )}
        </p>
      )}
    </section>
  );
}

/** Says why only part of the figures are compared (#1374). */
export function GapNotice({ gap, name }: { gap: Gap | null; name: string }) {
  if (gap === null || gap === 'unknown') return null;
  const Name = name.charAt(0).toUpperCase() + name.slice(1);
  const [title, why] = {
    'no-costs': [T.gap.hasNoCosts(Name), T.gap.noCostsWhy],
    'part-costs': [T.gap.partHasNoCosts(name), T.gap.partWhy],
    'no-sales': [T.gap.noSalesTitle(Name), T.gap.noSalesWhy],
  }[gap];
  return (
    <p className="finance-gap">
      <strong>{title}.</strong> {why}
    </p>
  );
}

/**
 * The top of Resumen and of Desglose: what the period left, its % of sales and the change in pesos.
 * A loss has its own words.
 */
export function ResultFigure({
  profit,
  sales,
  previous,
  dates,
  was,
  gap = null,
  testId,
}: {
  profit: number;
  sales: number;
  /** The compared period's profit; null when there is nothing to compare with. */
  previous: number | null;
  /** The period's dates and the compared period's name. */
  dates: string;
  was: string;
  /** Why the profit is not compared (#1374); null when it is. */
  gap?: Gap | null;
  testId: string;
}) {
  const pct = percentOf(Math.abs(profit), sales);
  const diff = previous === null ? null : profit - previous;
  const uncompared = {
    'no-costs': T.gap.noCostsOf(was),
    'part-costs': T.gap.partCostsOf(was),
    'no-sales': T.gap.noSales,
    unknown: T.gap.none,
  };
  return (
    <div className="finance-hero-main">
      <p className="finance-hero-label">
        {isLoss(profit) ? T.result.loss : T.result.profit} ·{' '}
        <span className="finance-hero-dates">{dates}</span>
      </p>
      <p className="finance-hero-value mono" data-testid={testId}>
        {pesos(Math.abs(profit))}
      </p>
      <p className="finance-result-sub">
        {pct !== null && <>{T.result.ofSales(pct)} · </>}
        {gap !== null ? (
          uncompared[gap]
        ) : diff === null ? (
          T.noPrevious
        ) : diff === 0 ? (
          T.same(was)
        ) : (
          <>
            <strong className="mono">
              {diff > 0 ? '+' : '−'}
              {pesos(Math.abs(diff))}
            </strong>{' '}
            {T.result.versus(was)}
          </>
        )}
      </p>
    </div>
  );
}

/** "Cómo se reparten tus ventas": a stacked bar and its legend in % of sales. */
export function SalesShare({ split, className = '' }: { split: SalesSplit; className?: string }) {
  const id = useId();
  // On a loss the costs are more than the sales: the bar shows them in proportion to each other.
  const shown = split.parts.filter((p) => p.key !== 'loss' && p.centavos > 0);
  const width = shown.reduce((a, p) => a + p.centavos, 0) || 1;
  return (
    <section
      className={`finance-split ${className}${split.loss ? ' is-loss' : ''}`}
      aria-labelledby={id}
    >
      <p id={id} className="finance-block-title">
        {T.share.title}
      </p>
      <div className="finance-split-bar" aria-hidden="true">
        {shown.map((p) => (
          <span
            key={p.key}
            className={`part-${p.key}`}
            style={{ width: `${(p.centavos / width) * 100}%` }}
          />
        ))}
      </div>
      <ul className="finance-split-legend" data-testid="share">
        {split.parts.map((p) => (
          <li
            key={p.key}
            data-part={p.key}
            className={
              p.key === 'profit' ? 'is-profit-line' : p.key === 'loss' ? 'is-loss-line' : undefined
            }
          >
            <span className={`finance-swatch part-${p.key}`} aria-hidden="true" />
            <span>{T.share[p.key]}</span>
            <span className="mono">{p.pct}%</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
