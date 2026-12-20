import { type KeyboardEvent, useCallback, useId, useMemo, useRef } from 'react';
import { type Dashboard, type IncomeStatement, isApiError } from '@tamal/api-client';
import { connectionStatus } from '../../../connectivity/connectivity';
import { useConnectivity } from '../../../connectivity/store';
import { formatCentavos } from '../../../strings';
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
  previousName,
  splitOf100,
} from './summary';
import { Breakdown } from './Breakdown';
import { Missing, Per100, ProfitChart } from './SummaryBlocks';
import { BestWorstDishes } from './BestWorstDishes';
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

/** Whole pesos, as the B sketch ("$50,650"): the Resumen reads at a glance; the Desglose keeps centavos. */
export function pesos(centavos: number): string {
  return formatCentavos(Math.round(centavos / 100) * 100).replace(/\.00$/, '');
}

const ARROW = { up: '▲', down: '▼', same: '■' } as const;

function Change({
  change,
  text,
  className,
}: {
  change: MoneyChange | PointsChange;
  text: string;
  className: string;
}) {
  return (
    <span className={`${className} tone-${change.tone}`} data-tone={change.tone}>
      <span aria-hidden="true">{ARROW[change.direction]}</span> {text}
      {/* the judgement is the colour on screen; a screen reader still hears it */}
      {change.tone === 'watch' && <span className="sr-only"> · {T.review}</span>}
    </span>
  );
}

function moneyText(change: MoneyChange, name: string): string {
  if (change.direction === 'same') return T.same(name);
  return `${change.sign}${pesos(change.amount)} ${T.vs(name)}`;
}

function pctText(pct: string | null | undefined): string {
  if (pct === null || pct === undefined) return '';
  const n = Number(pct);
  return ` · ${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(1)}%`;
}

const DAY_SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MONTH_SHORT = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
];
const dayText = (iso: string, withMonth: boolean): string => {
  const [y = 0, m = 1, d = 1] = iso.split('-').map(Number);
  const wd = DAY_SHORT[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? '';
  return `${wd} ${String(d)}${withMonth ? ` ${MONTH_SHORT[m - 1] ?? ''}` : ''}`;
};
/** "lun 14 – dom 20 dic"; one day alone "dom 20 dic"; across months each day says its month. */
export function rangeText(range: DateRange): string {
  if (range.start === range.end) return dayText(range.end, true);
  const sameMonth = range.start.slice(0, 7) === range.end.slice(0, 7);
  return `${dayText(range.start, !sameMonth)} – ${dayText(range.end, true)}`;
}

interface Loaded {
  key: string;
  dashboard: Dashboard;
  /** Null when only the by-day detail could not load: the figures still show. */
  statement: IncomeStatement | null;
}

/**
 * Finanzas › Resumen (#1111): the "Ganaste" card and the three figures, with the tabs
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
    // in parallel: the figures and the days come from two endpoints
    const [dashboard, statement] = await Promise.allSettled([
      api.call('getDashboard', { query: where }),
      api.call('getIncomeStatement', { query: { ...where, granularity: 'day' } }),
    ]);
    if (dashboard.status === 'rejected') throw dashboard.reason;
    if (statement.status === 'rejected') {
      // an expired session ends the screen; any other failure only costs the detail
      if (isApiError(statement.reason) && statement.reason.status === 401) throw statement.reason;
      return { key, dashboard: dashboard.value, statement: null };
    }
    return { key, dashboard: dashboard.value, statement: statement.value };
  }, [api, key, range, place]);
  const { data, failed, reload } = useServerData(fetchIt, key, onExpired, T.error);
  const current = data !== null && data.key === key ? data : null;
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
          <h2 className="finance-title">{T.title}</h2>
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
          </div>
        ) : (
          <Figures
            d={current.dashboard}
            statement={current.statement}
            period={period}
            range={range}
            today={today}
            onOpenExpenses={onOpenExpenses}
            onRetry={reload}
          />
        )}
      </div>
    </div>
  );
}

function Figures({
  d,
  statement,
  period,
  range,
  today,
  onOpenExpenses,
  onRetry,
}: {
  d: Dashboard;
  statement: IncomeStatement | null;
  period: Period;
  range: DateRange;
  today: string;
  onOpenExpenses: (() => void) | undefined;
  onRetry: () => void;
}) {
  const name = previousName(range);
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
  const profit = compareMoney(d.net_profit.value, d.net_profit.previous ?? null, 'income');
  const sales = compareMoney(d.net_sales.value, d.net_sales.previous ?? null, 'income');
  const cost = compareMoney(d.cost_of_goods.value, d.cost_of_goods.previous ?? null, 'cost');
  const margin = comparePoints(d.gross_margin_pct.value, d.gross_margin_pct.previous ?? null);
  const marginValue = d.gross_margin_pct.value;
  const loss = isLoss(d.net_profit.value);
  const split = statement === null ? null : splitOf100(statement.total.lines);
  return (
    <div className="finance-stack finance-board">
      <div className={loss ? 'finance-lead is-loss' : 'finance-lead'}>
        <section
          className={loss ? 'finance-hero is-loss' : 'finance-hero'}
          aria-label={loss ? T.heroLoss : T.hero}
        >
          <div className="finance-hero-main">
            <p className="finance-hero-label">
              {loss ? T.heroLoss : T.hero} {T.heroWhen[period]} ·{' '}
              <span className="finance-hero-dates">{rangeText(range)}</span>
            </p>
            <p className="finance-hero-value mono" data-testid="profit">
              {pesos(Math.abs(d.net_profit.value))}
            </p>
          </div>
          {d.net_profit.previous === null || d.net_profit.previous === undefined ? (
            <p className="finance-hero-change">{T.noPrevious}</p>
          ) : (
            <Change
              className="finance-hero-change"
              change={profit}
              text={moneyText(profit, name) + pctText(d.net_profit.change_pct)}
            />
          )}
        </section>
        {statement !== null && period !== 'day' && (
          <ProfitChart
            bars={dayBars(statement.periods, today, period)}
            money={pesos}
            period={period}
          />
        )}
      </div>
      {missing}
      <div className="finance-figures">
        <Figure label={T.figures.sales} value={pesos(d.net_sales.value)}>
          <Change className="finance-change" change={sales} text={moneyText(sales, name)} />
        </Figure>
        <Figure label={T.figures.cost} value={pesos(d.cost_of_goods.value)}>
          <Change className="finance-change" change={cost} text={moneyText(cost, name)} />
        </Figure>
        <Figure
          label={T.figures.margin}
          value={marginValue === null ? '—' : `${Number(marginValue).toFixed(1)}%`}
        >
          <Change
            className="finance-change"
            change={margin}
            text={
              margin.direction === 'same'
                ? T.same(name)
                : `${margin.sign}${margin.points} ${T.points} ${T.vs(name)}`
            }
          />
        </Figure>
      </div>
      {split !== null && <Per100 split={split} />}
      <BestWorstDishes d={d} />
    </div>
  );
}

function Figure({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children: React.ReactNode;
}) {
  return (
    <div className="finance-figure card card-glass">
      <p className="finance-figure-label">{label}</p>
      <p className="finance-figure-value mono">{value}</p>
      {children}
    </div>
  );
}
