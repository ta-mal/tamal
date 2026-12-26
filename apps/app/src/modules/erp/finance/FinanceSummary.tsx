import { useShowBranch } from '../../../shell/branch';
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type Dashboard,
  type IncomeStatement,
  isApiError,
  roleHasPermission,
  type SalesGoalWeek,
} from '@tamal/api-client';
import { toast } from 'sonner';
import { connectionStatus } from '../../../connectivity/connectivity';
import { useConnectivity } from '../../../connectivity/store';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import { useUrlParam } from '../../../useUrlParam';
import { useBusinessDate } from './businessDay';
import './finance.css';
import {
  compareMoney,
  comparePoints,
  dayBars,
  type DateRange,
  type MoneyChange,
  type Period,
  type PointsChange,
  type ShortPeriod,
  isLoss,
  missingItems,
  periodRange,
  pesos,
  rangeText,
  salesSplit,
} from './summary';
import {
  chartUnit,
  type CompareBar,
  compareBars,
  type CompareMode,
  type Comparison,
  comparison,
  comparisonGap,
  customRange,
  type Gap,
  datesText,
  daysIn,
  latestOtherStart,
  parseDay,
  withPrevious,
} from './periods';
import { CompareChart } from './CompareChart';
import { type Choice, PeriodSheet } from './PeriodSheet';
import { Breakdown } from './Breakdown';
import { DailyEntry, DailySummary } from './DailySummary';
import { DayChart, GapNotice, Missing, ResultFigure, SalesShare } from './SummaryBlocks';
import { primeCost } from './statement';
import { LostMoney, useLostMoney } from './LostMoney';
import { BestWorstDishes } from './BestWorstDishes';
import { type ClosedDays, dayGoal } from './goals';
import { SalesGoalsSheet } from './SalesGoalsSheet';
import { SUMMARY_ES as T } from './summaryStrings';

const ALL = '';
// The address-bar words (#1122, #1373); anything else falls back to Semana / Periodo anterior /
// Todas / Resumen.
const WORDS = { day: 'dia', week: 'semana', month: 'mes', year: 'anio', custom: 'fechas' } as const;
type Word = (typeof WORDS)[Period];
const parsePeriod = (raw: string): Word | null =>
  Object.values(WORDS).find((w) => w === raw) ?? null;
const MODE_WORDS = { previous: 'anterior', year: 'anio', other: 'otras' } as const;
type ModeWord = (typeof MODE_WORDS)[CompareMode];
const parseMode = (raw: string): ModeWord | null =>
  Object.values(MODE_WORDS).find((w) => w === raw) ?? null;
const parseTab = (raw: string): 'resumen' | 'desglose' | null => (raw === 'desglose' ? raw : null);
const parseDaily = (raw: string): 'resumen' | null => (raw === 'resumen' ? raw : null);
const parseText = (raw: string): string => raw;

const ARROW = { up: '▲', down: '▼', same: '■' } as const;

interface Loaded {
  key: string;
  dashboard: Dashboard;
  /** Null when only the by-day detail could not load: the figures still show. */
  statement: IncomeStatement | null;
  /** The compared period's statement, for the prime cost and the chart; null without it. */
  before: IncomeStatement | null;
}

interface FinanceProps {
  admin: AdminContextValue;
  /** Opens Finanzas › Gastos y nómina; absent when the person cannot open it. */
  onOpenExpenses?: (() => void) | undefined;
  /** Opens Gastos y nómina with "Nuevo gasto" open; absent when the person cannot record one. */
  onNewExpense?: (() => void) | undefined;
  /** Goes to Inventario; absent when the person cannot open it. */
  onInventory?: (() => void) | undefined;
}

/** Finanzas: the figures of a period, or the last day told short (`?dia=resumen`, #214). */
export function FinanceSummary({
  onAlerts,
  ...props
}: FinanceProps & { onAlerts?: (() => void) | undefined }) {
  const [daily, setDaily] = useUrlParam('dia', parseDaily, '');
  if (daily === '') {
    return (
      <PeriodSummary
        {...props}
        onDaily={() => {
          setDaily('resumen');
        }}
      />
    );
  }
  return (
    <DailySummary
      admin={props.admin}
      onOpenExpenses={props.onOpenExpenses}
      onAlerts={onAlerts}
      onBack={() => {
        setDaily('');
      }}
      onDay={(day) => {
        // every branch, that day alone: the same figures the summary said
        const url = new URL(window.location.href);
        url.search = new URLSearchParams({
          periodo: WORDS.custom,
          desde: day,
          hasta: day,
        }).toString();
        window.history.replaceState(window.history.state, '', url);
        setDaily('');
      }}
    />
  );
}

/**
 * Finanzas › Resumen (#1111, #1355): the profit with its daily chart, four figures, with the tabs
 * Resumen | Desglose sharing the period, the comparison and the branch. The numbers are the API's
 * (`GET /v1/reports/dashboard`); this only reads and says them. The period, comparison, branch and
 * tab live in the address bar
 * (`?periodo=fechas&desde=…&hasta=…&comparar=otras&contra=…&sucursal=<id>&vista=desglose`, #1122), so reload, back/forward and a
 * shared link keep them.
 */
function PeriodSummary({
  admin,
  onOpenExpenses,
  onNewExpense,
  onInventory,
  onDaily,
}: FinanceProps & { onDaily: () => void }) {
  const { api, onExpired, locations } = admin;
  const [tabWord, setTabWord] = useUrlParam('vista', parseTab, 'resumen');
  const tab = tabWord === 'desglose' ? 'breakdown' : 'summary';
  const setTab = (t: 'summary' | 'breakdown') => {
    setTabWord(t === 'breakdown' ? 'desglose' : 'resumen');
  };
  const [word, setWord] = useUrlParam('periodo', parsePeriod, WORDS.week);
  const [fromRaw, setFrom] = useUrlParam('desde', parseDay, '');
  const [toRaw, setTo] = useUrlParam('hasta', parseDay, '');
  const [modeWord, setModeWord] = useUrlParam('comparar', parseMode, MODE_WORDS.previous);
  const [otherRaw, setOther] = useUrlParam('contra', parseDay, '');
  const [rawPlace, setPlace] = useUrlParam('sucursal', parseText, ALL);
  // a branch the person cannot see (or one that no longer exists) is Todas, silently
  const place = locations.some((l) => l.id === rawPlace) ? rawPlace : ALL;
  useShowBranch(locations.find((l) => l.id === place)?.name ?? null);
  const today = useBusinessDate();
  const asked =
    (Object.keys(WORDS) as Period[]).find((p) => WORDS[p] === word) ?? ('week' as const);
  const chosen = asked === 'custom' ? customRange(fromRaw, toRaw, today) : null;
  // chosen dates that do not hold up are Semana
  const period: Period = asked === 'custom' && chosen === null ? 'week' : asked;
  const [start, end] = (() => {
    const r = period === 'custom' ? chosen : periodRange(period, today);
    return [r?.start ?? today, r?.end ?? today];
  })();
  const range = useMemo(() => ({ start, end }), [start, end]);
  const askedMode =
    (Object.keys(MODE_WORDS) as CompareMode[]).find((m) => MODE_WORDS[m] === modeWord) ??
    'previous';
  const mode: CompareMode =
    askedMode === 'other' && (otherRaw === '' || otherRaw > latestOtherStart(range, today))
      ? 'previous'
      : askedMode;
  const other = mode === 'other' ? otherRaw : '';
  const cmp = useMemo(() => comparison(period, range, mode, other), [period, range, mode, other]);
  // Día, Semana and Mes keep their words; a year and chosen dates say the year
  const dates = period === 'year' || period === 'custom' ? datesText(range) : rangeText(range);
  const key = `${range.start}:${range.end}:${cmp.range.start}:${cmp.range.end}:${mode}:${period}:${place}`;
  const apply = (c: Choice) => {
    setWord(WORDS[c.period]);
    setFrom(c.period === 'custom' ? c.from : '');
    setTo(c.period === 'custom' ? c.to : '');
    setModeWord(MODE_WORDS[c.mode]);
    setOther(c.mode === 'other' ? c.other : '');
    setPicking(false);
  };
  const [picking, setPicking] = useState(false);
  const ids = useId();

  const fetchIt = useCallback(async (): Promise<Loaded> => {
    const branch = place === ALL ? {} : { location_id: place };
    const where = (r: DateRange) => ({ start: r.start, end: r.end, ...branch });
    // only the dashboard is essential: a statement that fails costs its detail, not the screen
    const optional = (r: DateRange, granularity: 'day' | 'total') =>
      api
        .call('getIncomeStatement', { query: { ...where(r), granularity } })
        .catch((e: unknown) => {
          // an expired session ends the screen
          if (isApiError(e) && e.status === 401) throw e;
          return null;
        });
    // in parallel: the figures, the days and the compared period come from separate calls
    const [now, past, statement, before] = await Promise.all([
      api.call('getDashboard', { query: where(range) }),
      // the dashboard only knows the previous period: any other is asked for
      cmp.mode === 'previous' ? null : api.call('getDashboard', { query: where(cmp.range) }),
      optional(range, 'day'),
      // by day only where the chart draws both periods
      optional(cmp.range, cmp.mode === 'previous' ? 'total' : 'day'),
    ]);
    const dashboard = past === null ? now : withPrevious(now, past);
    return { key, dashboard, statement, before };
  }, [api, key, range, cmp, place]);
  const { data, failed, reload } = useServerData(fetchIt, key, onExpired, T.error);
  const current = data !== null && data.key === key ? data : null;
  // the goals are apart from the figures: when they fail, the chart just has none
  const fetchGoals = useCallback(async () => {
    const [weeks, places] = await Promise.all([
      api.listAll('listSalesGoals'),
      // without the branches' closed days, every branch counts as open
      api.listAll('listLocations').catch((e: unknown) => {
        if (isApiError(e) && e.status === 401) throw e;
        return [];
      }),
    ]);
    const closed: ClosedDays = new Map(places.map((l) => [l.id, l.closed_weekdays ?? []]));
    return { weeks, closed };
  }, [api]);
  const goals = useServerData(fetchGoals, api, onExpired, T.error);
  const lost = useLostMoney(admin, range.end, today, place);
  const [editing, setEditing] = useState(false);
  const status = connectionStatus(useConnectivity());
  const tabs = useRef<Record<string, HTMLButtonElement | null>>({});

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = tab === 'summary' ? 'breakdown' : 'summary';
    setTab(next);
    tabs.current[next]?.focus();
  };

  return (
    <div className="finance">
      <div className="finance-head">
        <div className="finance-head-left">
          <div
            role="tablist"
            aria-label={T.tabs.label}
            className="finance-tabs finance-tabs-pill"
            onKeyDown={onTabKey}
          >
            {(['summary', 'breakdown'] as const).map((t) => (
              <button
                key={t}
                ref={(el) => {
                  tabs.current[t] = el;
                }}
                type="button"
                role="tab"
                id={`${ids}-${t}`}
                aria-selected={tab === t}
                aria-controls={`${ids}-panel`}
                tabIndex={tab === t ? 0 : -1}
                className="finance-tab"
                onClick={() => {
                  setTab(t);
                }}
              >
                {T.tabs[t]}
              </button>
            ))}
          </div>
        </div>
        <div className="finance-controls">
          {/* here and not on the chart: goals are set before the week has sales */}
          {tab === 'summary' &&
            goals.data !== null &&
            roleHasPermission(admin.role, 'finance.write') && (
              <button
                type="button"
                className="btn btn-outline finance-goals-open"
                onClick={() => {
                  setEditing(true);
                }}
              >
                {T.goals.open}
              </button>
            )}
          {onNewExpense !== undefined && (
            <button type="button" className="btn btn-primary finance-new" onClick={onNewExpense}>
              {T.newExpense}
            </button>
          )}
          {status !== 'online' && <span className="chip chip-warn">{T.offline}</span>}
        </div>
      </div>
      <div className="finance-filters">
        {(
          [
            ['view', T.panel.view, T.periods[period]],
            ['compare', T.panel.compare, T.compare[mode]],
          ] as const
        ).map(([k, label, value]) => (
          <div key={k} className="finance-filter">
            <span id={`${ids}-${k}-label`}>{label}</span>
            <button
              type="button"
              id={`${ids}-${k}`}
              className={k === 'compare' && mode !== 'previous' ? 'is-on' : undefined}
              aria-labelledby={`${ids}-${k}-label ${ids}-${k}`}
              aria-haspopup="dialog"
              onClick={() => {
                setPicking(true);
              }}
            >
              {value}
              <svg className="finance-caret" viewBox="0 0 16 16" aria-hidden="true">
                <path d="m4 6 4 4 4-4" />
              </svg>
            </button>
          </div>
        ))}
        <div className="field finance-pill finance-place">
          <label htmlFor={`${ids}-place`} className="sr-only">
            {T.placeLabel}
          </label>
          <select
            id={`${ids}-place`}
            value={place}
            onChange={(e) => {
              setPlace(e.target.value);
            }}
          >
            <option value={ALL}>{T.allPlaces}</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div role="tabpanel" id={`${ids}-panel`} aria-labelledby={`${ids}-${tab}`}>
        {tab === 'summary' && <DailyEntry admin={admin} onOpen={onDaily} />}
        {tab === 'breakdown' ? (
          <Breakdown
            admin={admin}
            period={period}
            range={range}
            place={place}
            cmp={cmp}
            dates={dates}
          />
        ) : failed !== null && current === null ? (
          <div className="stack">
            <p className="notice notice-error" role="alert">
              {failed}
            </p>
            <button type="button" className="btn btn-outline" onClick={reload}>
              {T.retry}
            </button>
          </div>
        ) : current === null ? (
          <div className="finance-skeleton" role="status" aria-label={T.loading}>
            <span className="finance-bone finance-bone-hero" />
            <span className="finance-bone" />
            <span className="finance-bone" />
            <span className="finance-bone" />
            <span className="finance-bone" />
          </div>
        ) : (
          <Figures
            d={current.dashboard}
            statement={current.statement}
            before={current.before}
            period={period}
            range={range}
            cmp={cmp}
            dates={dates}
            today={today}
            onOpenExpenses={onOpenExpenses}
            onRetry={reload}
            goals={goals.data}
            place={place}
            lost={
              <LostMoney
                lost={lost}
                locations={locations}
                today={today}
                onInventory={onInventory}
              />
            }
          />
        )}
      </div>
      {picking && (
        <PeriodSheet
          choice={{ period, mode, from: range.start, to: range.end, other }}
          today={today}
          onClose={() => {
            setPicking(false);
          }}
          onApply={apply}
        />
      )}
      {editing && goals.data !== null && (
        <SalesGoalsSheet
          admin={admin}
          weeks={goals.data.weeks}
          place={place}
          today={today}
          onClose={() => {
            setEditing(false);
          }}
          onSaved={(week) => {
            goals.change((g) => ({
              ...g,
              weeks: g.weeks.map((w) => (w.location_id === week.location_id ? week : w)),
            }));
            setEditing(false);
            toast.success(T.goals.saved);
          }}
        />
      )}
    </div>
  );
}

function Figures({
  d,
  statement,
  before,
  period,
  range,
  cmp,
  dates,
  today,
  onOpenExpenses,
  onRetry,
  goals,
  place,
  lost,
}: {
  d: Dashboard;
  statement: IncomeStatement | null;
  before: IncomeStatement | null;
  period: Period;
  range: DateRange;
  cmp: Comparison;
  dates: string;
  today: string;
  onOpenExpenses: (() => void) | undefined;
  onRetry: () => void;
  goals: { weeks: SalesGoalWeek[]; closed: ClosedDays } | null;
  place: string;
  lost: ReactNode;
}) {
  // the plain chart of a week or a month against the one before; any other shows bars by day,
  // week or month, beside the compared ones when there is a comparison to see
  const plain: ShortPeriod | null =
    cmp.mode === 'previous' && (period === 'week' || period === 'month') ? period : null;
  const bars =
    statement === null || plain === null
      ? null
      : dayBars(statement.periods, today, plain, range.start);
  const unit = chartUnit(range);
  const paired: CompareBar[] | null =
    statement === null || plain !== null || period === 'day' || daysIn(range) === 1
      ? null
      : compareBars({
          range,
          now: statement.periods,
          compared: cmp.mode === 'previous' ? undefined : cmp.range,
          before: cmp.mode === 'previous' ? undefined : before?.periods,
          mode: cmp.mode,
          period,
          unit,
        });
  // goals only in Semana and Mes (#1373)
  const goalsOf = (list: readonly { date: string }[]) =>
    goals === null || (period !== 'week' && period !== 'month')
      ? undefined
      : list.map((b) => dayGoal(b.date, goals.weeks, goals.closed, place));
  const missing =
    statement === null ? (
      <p className="finance-detail-error" role="status">
        {T.detailError} ·{' '}
        <button type="button" className="finance-missing-link" onClick={onRetry}>
          {T.retry}
        </button>
      </p>
    ) : (
      <Missing
        items={missingItems(statement.total.quality.missing_es ?? [])}
        onOpen={onOpenExpenses}
      />
    );
  if (d.net_sales.value === 0 && d.tickets.value === 0) {
    return (
      <div className="finance-stack">
        {missing}
        <p className="hint finance-empty">{T.empty[period]}</p>
        {lost}
      </div>
    );
  }
  const gap = comparisonGap(before?.total ?? null);
  const loss = isLoss(d.net_profit.value);
  const split = statement === null ? null : salesSplit(statement.total.lines);
  return (
    <div className="finance-stack finance-board">
      <div className="finance-lead">
        <section
          className={loss ? 'finance-hero is-loss' : 'finance-hero'}
          aria-label={loss ? T.result.loss : T.result.profit}
        >
          <ResultFigure
            profit={d.net_profit.value}
            sales={d.net_sales.value}
            previous={d.net_profit.previous ?? null}
            dates={dates}
            was={cmp.name}
            gap={gap}
            testId="profit"
          />
        </section>
        {bars !== null && plain !== null && (
          <DayChart bars={bars} period={plain} goals={goalsOf(bars)} />
        )}
        {paired !== null && (
          <CompareChart
            today={today}
            bars={paired}
            unit={unit}
            heads={
              cmp.mode === 'previous' || before === null || gap === 'no-sales' ? null : cmp.head
            }
            profitCompares={gap === null}
            goals={goalsOf(paired)}
          />
        )}
      </div>
      <GapNotice gap={gap} name={cmp.name} />
      {missing}
      {lost}
      <KeyFigures
        d={d}
        statement={statement}
        before={before}
        tag={cmp.tag}
        gap={gap}
        name={cmp.name}
      />
      {split !== null && <SalesShare split={split} className="card card-glass" />}
      <BestWorstDishes d={d} />
    </div>
  );
}

/** "▲ 1.8%": the arrow is for the eye, the word for a screen reader. */
function Moved({ change, text }: { change: MoneyChange | PointsChange; text: string }) {
  return (
    <span className={`finance-change tone-${change.tone}`} data-tone={change.tone}>
      <span aria-hidden="true">{ARROW[change.direction]}</span>
      {change.direction !== 'same' && (
        <span className="sr-only">{T.moved[change.direction]}</span>
      )}{' '}
      {text}
      {/* the judgement is the colour on screen; a screen reader still hears it */}
      {change.tone === 'watch' && <span className="sr-only"> · {T.review}</span>}
    </span>
  );
}

/** A money figure's change as a percent, the API's own; nothing without a previous figure. */
function MovedPct({ metric }: { metric: Dashboard['net_sales'] }) {
  if (metric.change_pct === null || metric.change_pct === undefined) return null;
  return (
    <Moved
      change={compareMoney(metric.value, metric.previous ?? null, 'income')}
      text={`${Math.abs(Number(metric.change_pct)).toFixed(1)}%`}
    />
  );
}

/** Ventas netas, Ticket promedio, Margen bruto and Costo primo. */
function KeyFigures({
  d,
  statement,
  before,
  tag,
  gap,
  name,
}: {
  d: Dashboard;
  statement: IncomeStatement | null;
  before: IncomeStatement | null;
  /** What the compared figures are called; null for "antes". */
  tag: string | null;
  /** Why costs, or everything, are not compared (#1374). */
  gap: Gap | null;
  name: string;
}) {
  const tickets = d.tickets.value;
  const margin = d.gross_margin_pct;
  const marginChange = comparePoints(margin.value, margin.previous ?? null);
  const prime =
    statement === null ? null : primeCost(statement.total.lines, before?.total.lines ?? null);
  const said = (value: string) => (tag === null ? T.before(value) : `${tag}: ${value}`);
  const was = (centavos: number | null | undefined) =>
    centavos === null || centavos === undefined ? null : said(pesos(centavos));
  const noSales = gap === 'no-sales';
  // what margin and prime cost say under "Sin comparación"
  const uncompared =
    gap === null || gap === 'unknown'
      ? null
      : gap === 'no-sales'
        ? T.gap.noSales
        : gap === 'no-costs'
          ? T.gap.hasNoCosts(name)
          : T.gap.partHasNoCosts(name);
  const none = <p className="finance-change tone-neutral">{T.gap.none}</p>;
  const line = (...parts: (string | null)[]) => parts.filter((p) => p !== null).join(' · ');
  return (
    <div className="finance-figures">
      <Figure id="sales" label={T.figures.sales} value={pesos(d.net_sales.value)}>
        {!noSales && <MovedPct metric={d.net_sales} />}
        <p className="finance-figure-note">
          {line(noSales ? T.gap.noSales : was(d.net_sales.previous), T.noVat)}
        </p>
      </Figure>
      <Figure
        id="ticket"
        label={T.figures.ticket}
        value={tickets === 0 ? '—' : pesos(d.average_ticket.value)}
      >
        {tickets > 0 && !noSales && <MovedPct metric={d.average_ticket} />}
        <p className="finance-figure-note">
          {tickets === 0
            ? T.noTickets
            : line(
                // no tickets then: its average of zero is not a figure to compare with
                noSales || d.tickets.previous === 0 ? null : was(d.average_ticket.previous),
                T.tickets(tickets),
              )}
        </p>
      </Figure>
      <Figure
        id="margin"
        label={T.figures.margin}
        value={margin.value === null ? '—' : `${Number(margin.value).toFixed(1)}%`}
      >
        {gap !== null ? (
          <>
            {none}
            {uncompared !== null && <p className="finance-figure-note">{uncompared}</p>}
          </>
        ) : (
          margin.value !== null &&
          margin.previous !== null &&
          margin.previous !== undefined && (
            <>
              <Moved change={marginChange} text={`${marginChange.points} ${T.points}`} />
              <p className="finance-figure-note">
                {said(`${Number(margin.previous).toFixed(1)}%`)}
              </p>
            </>
          )
        )}
      </Figure>
      <Figure
        id="prime"
        label={T.figures.prime}
        value={prime === null ? '—' : `${prime.pct.toFixed(1)}%`}
      >
        {gap !== null
          ? none
          : typeof prime?.moved === 'number' && (
              <Moved
                change={{
                  // a rise inside the normal range is said, not alarmed
                  tone:
                    prime.moved < 0 ? 'good' : prime.moved > 0 && prime.high ? 'watch' : 'neutral',
                  direction: prime.moved < 0 ? 'down' : prime.moved > 0 ? 'up' : 'same',
                  sign: '',
                  points: '',
                }}
                text={`${Math.abs(prime.moved).toFixed(1)} ${T.points}`}
              />
            )}
        <p className="finance-figure-note">{T.normal}</p>
      </Figure>
    </div>
  );
}

function Figure({
  id,
  label,
  value,
  children,
}: {
  id: string;
  label: string;
  value: string;
  children: React.ReactNode;
}) {
  return (
    <div className="finance-figure card card-glass" data-figure={id}>
      <p className="finance-figure-label">{label}</p>
      <p className="finance-figure-value mono">{value}</p>
      {children}
    </div>
  );
}
