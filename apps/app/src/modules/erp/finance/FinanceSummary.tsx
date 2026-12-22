import { type KeyboardEvent, useCallback, useId, useMemo, useRef, useState } from 'react';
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
  isLoss,
  missingItems,
  periodRange,
  pesos,
  previousRange,
  salesSplit,
} from './summary';
import { Breakdown } from './Breakdown';
import { DayChart, Missing, ResultFigure, SalesShare } from './SummaryBlocks';
import { primeCost } from './statement';
import { BestWorstDishes } from './BestWorstDishes';
import { type ClosedDays, dayGoal } from './goals';
import { SalesGoalsSheet } from './SalesGoalsSheet';
import { SUMMARY_ES as T } from './summaryStrings';

const PERIODS: readonly Period[] = ['day', 'week', 'month'];
const ALL = '';
// The address-bar words (#1122); anything else falls back to Semana / Todas / Resumen.
const WORDS = { day: 'dia', week: 'semana', month: 'mes' } as const;
type Word = (typeof WORDS)[Period];
const parsePeriod = (raw: string): Word | null =>
  Object.values(WORDS).find((w) => w === raw) ?? null;
const parseTab = (raw: string): 'resumen' | 'desglose' | null => (raw === 'desglose' ? raw : null);
const parseText = (raw: string): string => raw;

const ARROW = { up: '▲', down: '▼', same: '■' } as const;

interface Loaded {
  key: string;
  dashboard: Dashboard;
  /** Null when only the by-day detail could not load: the figures still show. */
  statement: IncomeStatement | null;
  /** The previous period's statement, for the prime cost; null without it. */
  before: IncomeStatement | null;
}

/**
 * Finanzas › Resumen (#1111, #1355): the profit with its daily chart, four figures, with the tabs
 * Resumen | Desglose sharing the period and the branch. The numbers are the API's
 * (`GET /v1/reports/dashboard`); this only reads and says them. The period, branch and tab live in the
 * address bar (`?periodo=mes&sucursal=<id>&vista=desglose`, #1122), so reload, back/forward and a
 * shared link keep them.
 */
export function FinanceSummary({
  admin,
  onOpenExpenses,
  onNewExpense,
}: {
  admin: AdminContextValue;
  /** Opens Finanzas › Gastos y nómina; absent when the person cannot open it. */
  onOpenExpenses?: (() => void) | undefined;
  /** Opens Gastos y nómina with "Nuevo gasto" open; absent when the person cannot record one. */
  onNewExpense?: (() => void) | undefined;
}) {
  const { api, onExpired, locations } = admin;
  const [tabWord, setTabWord] = useUrlParam('vista', parseTab, 'resumen');
  const tab = tabWord === 'desglose' ? 'breakdown' : 'summary';
  const setTab = (t: 'summary' | 'breakdown') => {
    setTabWord(t === 'breakdown' ? 'desglose' : 'resumen');
  };
  const [word, setWord] = useUrlParam('periodo', parsePeriod, WORDS.week);
  const period = PERIODS.find((p) => WORDS[p] === word) ?? 'week';
  const [rawPlace, setPlace] = useUrlParam('sucursal', parseText, ALL);
  // a branch the person cannot see (or one that no longer exists) is Todas, silently
  const place = locations.some((l) => l.id === rawPlace) ? rawPlace : ALL;
  const today = useBusinessDate();
  const range = useMemo(() => periodRange(period, today), [period, today]);
  const key = `${range.start}:${range.end}:${place}`;
  const ids = useId();

  const fetchIt = useCallback(async (): Promise<Loaded> => {
    const where = {
      start: range.start,
      end: range.end,
      ...(place === ALL ? {} : { location_id: place }),
    };
    const branch = place === ALL ? {} : { location_id: place };
    // only the dashboard is essential: a statement that fails costs its detail, not the screen
    const optional = (r: DateRange, granularity: 'day' | 'total') =>
      api
        .call('getIncomeStatement', {
          query: { start: r.start, end: r.end, granularity, ...branch },
        })
        .catch((e: unknown) => {
          // an expired session ends the screen
          if (isApiError(e) && e.status === 401) throw e;
          return null;
        });
    // in parallel: the figures, the days and the previous period come from separate calls
    const [dashboard, statement, before] = await Promise.all([
      api.call('getDashboard', { query: where }),
      optional(range, 'day'),
      optional(previousRange(range), 'total'),
    ]);
    return { key, dashboard, statement, before };
  }, [api, key, range, place]);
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
          <div className="field finance-pill">
            <label htmlFor={`${ids}-period`} className="sr-only">
              {T.periodLabel}
            </label>
            <select
              id={`${ids}-period`}
              value={period}
              onChange={(e) => {
                const p = PERIODS.find((x) => x === e.target.value);
                if (p !== undefined) setWord(WORDS[p]);
              }}
            >
              {PERIODS.map((p) => (
                <option key={p} value={p}>
                  {T.periods[p]}
                </option>
              ))}
            </select>
          </div>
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
      <div role="tabpanel" id={`${ids}-panel`} aria-labelledby={`${ids}-${tab}`}>
        {tab === 'breakdown' ? (
          <Breakdown admin={admin} period={period} range={range} place={place} />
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
            today={today}
            onOpenExpenses={onOpenExpenses}
            onRetry={reload}
            goals={goals.data}
            place={place}
          />
        )}
      </div>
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
  today,
  onOpenExpenses,
  onRetry,
  goals,
  place,
}: {
  d: Dashboard;
  statement: IncomeStatement | null;
  before: IncomeStatement | null;
  period: Period;
  range: DateRange;
  today: string;
  onOpenExpenses: (() => void) | undefined;
  onRetry: () => void;
  goals: { weeks: SalesGoalWeek[]; closed: ClosedDays } | null;
  place: string;
}) {
  const bars =
    statement === null || period === 'day'
      ? null
      : dayBars(statement.periods, today, period, range.start);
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
      </div>
    );
  }
  const loss = isLoss(d.net_profit.value);
  const split = statement === null ? null : salesSplit(statement.total.lines);
  return (
    <div className="finance-stack finance-board">
      <div className={loss ? 'finance-lead is-loss' : 'finance-lead'}>
        <section
          className={loss ? 'finance-hero is-loss' : 'finance-hero'}
          aria-label={loss ? T.result.loss : T.result.profit}
        >
          <ResultFigure
            profit={d.net_profit.value}
            sales={d.net_sales.value}
            previous={d.net_profit.previous ?? null}
            range={range}
            testId="profit"
          />
        </section>
        {bars !== null && (
          <DayChart
            bars={bars}
            period={period}
            goals={
              goals === null
                ? undefined
                : bars.map((b) => dayGoal(b.date, goals.weeks, goals.closed, place))
            }
          />
        )}
      </div>
      {missing}
      <KeyFigures d={d} statement={statement} before={before} />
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
}: {
  d: Dashboard;
  statement: IncomeStatement | null;
  before: IncomeStatement | null;
}) {
  const tickets = d.tickets.value;
  const margin = d.gross_margin_pct;
  const marginChange = comparePoints(margin.value, margin.previous ?? null);
  const prime =
    statement === null ? null : primeCost(statement.total.lines, before?.total.lines ?? null);
  const was = (centavos: number | null | undefined) =>
    centavos === null || centavos === undefined ? null : T.before(pesos(centavos));
  const line = (...parts: (string | null)[]) => parts.filter((p) => p !== null).join(' · ');
  return (
    <div className="finance-figures">
      <Figure id="sales" label={T.figures.sales} value={pesos(d.net_sales.value)}>
        <MovedPct metric={d.net_sales} />
        <p className="finance-figure-note">{line(was(d.net_sales.previous), T.noVat)}</p>
      </Figure>
      <Figure
        id="ticket"
        label={T.figures.ticket}
        value={tickets === 0 ? '—' : pesos(d.average_ticket.value)}
      >
        {tickets > 0 && <MovedPct metric={d.average_ticket} />}
        <p className="finance-figure-note">
          {tickets === 0 ? T.noTickets : line(was(d.average_ticket.previous), T.tickets(tickets))}
        </p>
      </Figure>
      <Figure
        id="margin"
        label={T.figures.margin}
        value={margin.value === null ? '—' : `${Number(margin.value).toFixed(1)}%`}
      >
        {margin.value !== null && margin.previous !== null && margin.previous !== undefined && (
          <>
            <Moved change={marginChange} text={`${marginChange.points} ${T.points}`} />
            <p className="finance-figure-note">
              {T.before(`${Number(margin.previous).toFixed(1)}%`)}
            </p>
          </>
        )}
      </Figure>
      <Figure
        id="prime"
        label={T.figures.prime}
        value={prime === null ? '—' : `${prime.pct.toFixed(1)}%`}
      >
        {typeof prime?.moved === 'number' && (
          <Moved
            change={{
              // a rise inside the normal range is said, not alarmed
              tone: prime.moved < 0 ? 'good' : prime.moved > 0 && prime.high ? 'watch' : 'neutral',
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
