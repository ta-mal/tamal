import { type CSSProperties, useId } from 'react';
import { type DayBar, type MissingItem, type ShortPeriod, pesos } from './summary';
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
 * "Metas de venta" (#1357): one bar per business day against its goal, and the button that edits
 * the goals, there before the week has sales. Without goals in the period it is only the button.
 * The values are in the list for a screen reader and show on hover; today's, the best and the
 * worst always show.
 */
export function GoalsCard({
  bars,
  period,
  goals,
  onEdit,
}: {
  bars: readonly DayBar[];
  period: ShortPeriod;
  /** Each bar's sales goal, null without one. */
  goals: readonly (number | null)[];
  /** Absent when the person cannot change them. */
  onEdit: (() => void) | undefined;
}) {
  const id = useId();
  const days = bars.flatMap((b) => (b.sales === null ? [] : [{ ...b, value: b.sales }]));
  const [first] = days;
  const hasGoals = first !== undefined && goals.some((g) => g !== null);
  if (!hasGoals && onEdit === undefined) return null;
  return (
    <section className="finance-chart card card-glass" aria-labelledby={id} data-view="sales">
      <div className="finance-chart-head">
        <h2 id={id} className="finance-block-title">
          {T.goals.title}
        </h2>
        {onEdit !== undefined && (
          <button type="button" className="btn btn-outline finance-goals-open" onClick={onEdit}>
            {T.goals.open}
          </button>
        )}
      </div>
      {hasGoals && <GoalBars bars={bars} days={days} first={first} period={period} goals={goals} />}
    </section>
  );
}

function GoalBars({
  bars,
  days,
  first,
  period,
  goals,
}: {
  bars: readonly DayBar[];
  /** The bars that have a figure. */
  days: readonly (DayBar & { value: number })[];
  first: DayBar & { value: number };
  period: ShortPeriod;
  goals: readonly (number | null)[];
}) {
  // a month's bars are thinner than a value: the values go in one line under the chart instead
  // shortcut: they get the summary line only, no line or mark per day; a week has both on its
  // bars, so it needs no summary
  const month = period === 'month';
  const progress = goalProgress(
    bars.map((b, i) => ({ sales: b.sales, goal: goals[i] ?? null, today: b.today })),
  );
  // the goal fits the scale even when it is above every bar
  const span = Math.max(
    1,
    ...days.map((b) => Math.abs(b.value)),
    ...(month ? [] : goals.map((g) => g ?? 0)),
  );
  // the best and the worst day show their value too, not only today
  const best = days.reduce((x, b) => (b.value > x.value ? b : x), first);
  const worst = days.reduce((x, b) => (b.value < x.value ? b : x), first);
  const shown = new Set([best.date, worst.date]);
  const today = days.find((b) => b.today);
  return (
    <>
      {month && progress !== null && (
        <p className="finance-goals-line" data-testid="chart-goals">
          {T.goals.progress(progress.reached, progress.days, progress.pct)}
        </p>
      )}
      <ul className="finance-sr" data-testid="chart-days">
        {days.map((b) => {
          const goal = goals[bars.findIndex((x) => x.date === b.date)] ?? null;
          const said = `${spoken(b.date)}: ${pesos(b.value)}`;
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
        className={month ? 'finance-bars is-month' : 'finance-bars has-goals'}
        aria-hidden="true"
        data-testid="chart-bars"
      >
        {bars.map((b, i) => {
          const value = b.sales;
          const cls = ['finance-bar', b.today && 'is-today'];
          if (b.today || shown.has(b.date)) cls.push('is-shown');
          const goal = month ? null : (goals[i] ?? null);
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
                    {month ? `${short(b.date)} · ${pesos(value)}` : pesos(value)}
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
                    {value === 0 ? pesos(0) : `${Math.floor(((value ?? 0) * 100) / goal)}%`}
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
      <p
        className={month ? 'finance-chart-legend' : 'finance-chart-legend is-week'}
        data-testid="chart-legend"
      >
        <span>
          Mejor: {short(best.date)} · <span className="mono">{pesos(best.value)}</span>
        </span>
        <span>
          Peor: {short(worst.date)} · <span className="mono">{pesos(worst.value)}</span>
        </span>
        {today && (
          <span className="is-today">
            Hoy: <span className="mono">{pesos(today.value)}</span>
          </span>
        )}
      </p>
    </>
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
