import { useShowBranch } from '../../../shell/branch';
import { useCallback, useId, useMemo, useState } from 'react';
import { DateRow } from '../../../ui/DateRow';
import {
  type Dashboard,
  type IncomeStatement,
  isApiError,
  roleHasPermission,
} from '@tamal/api-client';
import { toast } from 'sonner';
import { connectionStatus } from '../../../connectivity/connectivity';
import { useConnectivity } from '../../../connectivity/store';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import { useUrlParam } from '../../../useUrlParam';
import { BestWorstDishes } from './BestWorstDishes';
import { type Against, compares, type CostColors, COST_KEYS, costs, STARTER_COLORS } from './board';
import { AccountPanel } from './Breakdown';
import { useBusinessDate } from './businessDay';
import { DailyEntry, DailySummary } from './DailySummary';
import { type ClosedDays, dayGoal } from './goals';
import { LostMoney, useLostMoney } from './LostMoney';
import {
  addDays,
  chartUnit,
  comparedPoints,
  comparedRange,
  type CompareMode,
  gapOf,
  customRange,
  datesText,
  daysIn,
  parseDay,
  unevenDays,
} from './periods';
import { SalesGoalsSheet } from './SalesGoalsSheet';
import { dayBars, type DateRange, missingItems, type Period, periodRange } from './summary';
import { GoalsCard, Missing } from './SummaryBlocks';
import { Blocks, CostPanel, CostsRing, LinesChart, PeriodPanel } from './SummaryBoard';
import { SUMMARY_ES as T } from './summaryStrings';
import './finance.css';

const ALL = '';
// The address-bar words (#1122, #1373); anything else is this week, nothing compared, every branch.
const WORDS = {
  day: 'dia',
  week: 'semana',
  'last-week': 'semana-pasada',
  month: 'mes',
  'last-month': 'mes-pasado',
  year: 'anio',
  custom: 'fechas',
} as const;
type Word = (typeof WORDS)[Period];
const parsePeriod = (raw: string): Word | null =>
  Object.values(WORDS).find((w) => w === raw) ?? null;
const MODE_WORDS = { previous: 'anterior', year: 'anio', custom: 'otras' } as const;
type ModeWord = (typeof MODE_WORDS)[CompareMode];
const parseMode = (raw: string): ModeWord | '' =>
  Object.values(MODE_WORDS).find((w) => w === raw) ?? '';
const options = <V extends string>(labels: Record<V, string>) =>
  (Object.keys(labels) as V[]).map((value) => ({ value, label: labels[value] }));
const PERIODS = options(T.periods);
const MODES = options(T.compare);
// `vista=desglose` was the tab Desglose: it opens the full account, so the old links still work
const parseView = (raw: string): 'desglose' | null => (raw === 'desglose' ? raw : null);
const parseDaily = (raw: string): 'resumen' | null => (raw === 'resumen' ? raw : null);
const parseText = (raw: string): string => raw;

interface Loaded {
  key: string;
  /** The figures of the board: the period, and each day, week or month of the chart. */
  statement: IncomeStatement;
  /** The period day by day, for the goals; null when not asked for, or it failed. */
  days: IncomeStatement | null;
  /** The tickets and the dishes; null when it failed: the figures still show. */
  dashboard: Dashboard | null;
  colors: CostColors;
}

interface FinanceProps {
  admin: AdminContextValue;
  /** Opens Gastos. */
  onOpenExpenses: () => void;
  /** Opens Gastos with "Nuevo gasto" open; absent when the person cannot record one. */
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
 * Finanzas › Resumen (#1111, #2058), a board: four figures, sales and profit over time and where
 * the costs went; under it the goals, the lost money and the dishes. The figures are the income
 * statement's (`GET /v1/finance/income-statement`), so the board, its panels and the full account
 * cannot differ. The period, comparison, branch and the open account live in the address bar
 * (`?periodo=fechas&desde=…&hasta=…&comparar=otras&contra=…&contrahasta=…&sucursal=<id>`, #1122),
 * so reload, back/forward and a shared link keep them.
 */
function PeriodSummary({
  admin,
  onOpenExpenses,
  onNewExpense,
  onInventory,
  onDaily,
}: FinanceProps & { onDaily: () => void }) {
  const { api, onExpired, locations } = admin;
  const [account, setAccount] = useUrlParam<'desglose' | ''>('vista', parseView, '');
  const [word, setWord] = useUrlParam('periodo', parsePeriod, WORDS.week);
  const [fromRaw, setFrom] = useUrlParam('desde', parseDay, '');
  const [toRaw, setTo] = useUrlParam('hasta', parseDay, '');
  const [modeWord, setModeWord] = useUrlParam<ModeWord | ''>('comparar', parseMode, '');
  const [otherFrom, setOtherFrom] = useUrlParam('contra', parseDay, '');
  const [otherTo, setOtherTo] = useUrlParam('contrahasta', parseDay, '');
  const [rawPlace, setPlace] = useUrlParam('sucursal', parseText, ALL);
  // a branch the person cannot see (or one that no longer exists) is Todas, silently
  const place = locations.some((l) => l.id === rawPlace) ? rawPlace : ALL;
  useShowBranch(locations.find((l) => l.id === place)?.name ?? null);
  const today = useBusinessDate();
  const asked =
    (Object.keys(WORDS) as Period[]).find((p) => WORDS[p] === word) ?? ('week' as const);
  const chosen = asked === 'custom' ? customRange(fromRaw, toRaw, today) : null;
  // chosen dates that do not hold up are this week
  const period: Period = asked === 'custom' && chosen === null ? 'week' : asked;
  const [start, end] = (() => {
    const r = period === 'custom' ? chosen : periodRange(period, today);
    return [r?.start ?? today, r?.end ?? today];
  })();
  const range = useMemo(() => ({ start, end }), [start, end]);
  const askedMode =
    (Object.keys(MODE_WORDS) as CompareMode[]).find((m) => MODE_WORDS[m] === modeWord) ?? null;
  // an old link says only where the other dates start: they last the same
  const other =
    askedMode === 'custom' && otherFrom !== ''
      ? customRange(otherFrom, otherTo || addDays(otherFrom, daysIn(range) - 1), today)
      : null;
  /** What it is compared with; null while nothing was asked for. */
  const mode = askedMode === 'custom' && other === null ? null : askedMode;
  /** Its dates; with nothing compared, the ones "Comparar" starts with. */
  const compared = other ?? comparedRange(range, mode === 'year' ? 'year' : 'previous');
  const unit = chartUnit(range);
  const key = [start, end, period, place].join(':');
  const pickPeriod = (next: Period, r: DateRange | null = null) => {
    setWord(WORDS[next]);
    setFrom(r?.start ?? '');
    setTo(r?.end ?? '');
  };
  const compareWith = (next: CompareMode | null, r: DateRange | null = null) => {
    setModeWord(next === null ? '' : MODE_WORDS[next]);
    setOtherFrom(r?.start ?? '');
    setOtherTo(r?.end ?? '');
  };
  const ids = useId();

  const fetchIt = useCallback(async (): Promise<Loaded> => {
    const branch = place === ALL ? {} : { location_id: place };
    const where = (r: DateRange) => ({ start: r.start, end: r.end, ...branch });
    // only the statement is essential: another read that fails costs its detail, not the screen
    const optional = <A,>(read: Promise<A>): Promise<A | null> =>
      read.catch((e: unknown) => {
        // an expired session ends the screen
        if (isApiError(e) && e.status === 401) throw e;
        return null;
      });
    const statementOf = (r: DateRange, granularity: 'day' | 'week' | 'month') =>
      api.call('getIncomeStatement', { query: { ...where(r), granularity } });
    const needsDays = unit !== 'day' && period === 'month';
    const [statement, byDay, dashboard, colors] = await Promise.all([
      statementOf(range, unit),
      needsDays ? optional(statementOf(range, 'day')) : null,
      optional(api.call('getDashboard', { query: where(range) })),
      api.call('getSettings').then(
        ({ chart_colors: c }): CostColors => ({
          supplies: c.supplies,
          payroll: c.payroll,
          expenses: c.expenses,
          fees: c.commissions,
        }),
        () => STARTER_COLORS,
      ),
    ]);
    const days = unit === 'day' ? statement : byDay;
    return { key, statement, days, dashboard, colors };
  }, [api, key, range, place, unit, period]);
  const { data, failed, reload } = useServerData(fetchIt, key, onExpired, T.error);
  const current = data !== null && data.key === key ? data : null;
  // the compared period is read apart, so turning it on or off never takes the figures away
  const beforeKey = mode === null ? '' : [compared.start, compared.end, place].join(':');
  const fetchBefore = async () => ({
    key: beforeKey,
    statement:
      mode === null
        ? null
        : await api.call('getIncomeStatement', {
            query: {
              start: compared.start,
              end: compared.end,
              granularity: 'day',
              ...(place === ALL ? {} : { location_id: place }),
            },
          }),
  });
  const past = useServerData(fetchBefore, beforeKey, onExpired, T.error);
  const before = past.data?.key === beforeKey ? past.data.statement : null;
  const found =
    before === null || current === null ? null : gapOf(current.statement.total, before.total);
  const gap = found?.gap ?? null;
  const days = unevenDays(range, compared);
  const against: Against | null =
    mode === null || (before === null && past.failed !== null)
      ? null
      : { lines: before?.total.lines ?? null, gap, days };
  const note =
    before === null
      ? null
      : [
          ...(gap === null
            ? []
            : [T.gap[gap](datesText(found?.side === 'now' ? range : compared))]),
          ...(days === null || gap === 'no-data' || gap === 'no-sales'
            ? []
            : [T.before.days(...days)]),
        ].join(' · ') || null;
  // the goals are apart from the figures: when they fail, there is just no card of them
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
  /** A cost, or the first day of a point of the chart: its figures are always the ones on screen. */
  const [opened, setOpened] = useState<string | null>(null);
  const status = connectionStatus(useConnectivity());
  const openAccount = () => {
    setAccount('desglose');
  };
  const close = () => {
    setOpened(null);
  };

  const board = ({ statement, days: byDay, dashboard, colors }: Loaded) => {
    const { total, periods } = statement;
    const openedCost = COST_KEYS.find((k) => k === opened);
    const openedPeriod = periods.find((p) => p.start === opened);
    const sold = total.lines.net_sales !== 0;
    const points =
      before !== null && against !== null && compares(against, true)
        ? comparedPoints(periods, unit, before.periods)
        : null;
    // the days past the chart's length are in "Antes" but have no place in the line
    const drawn = points?.filter((p) => p !== null) ?? [];
    const lineDates = {
      start: drawn[0]?.start ?? compared.start,
      end: drawn.at(-1)?.end ?? compared.end,
    };
    // goals only in Semana and Mes (#1373)
    const goalPeriod = period === 'month' ? 'month' : 'week';
    const goalBars =
      byDay !== null && period === goalPeriod
        ? dayBars(byDay.periods, today, goalPeriod, range.start)
        : [];
    return (
      <>
        {(sold || against !== null) && (
          <Blocks total={total} against={against} onAccount={openAccount} />
        )}
        {mode !== null && past.failed !== null && <DetailError onRetry={past.reload} />}
        {!sold && (
          <div className="board-empty">
            <p>{T.empty[period]}</p>
            {/* a rent paid in a week that sold nothing is still a cost */}
            {against === null && total.lines.net_profit !== 0 && (
              <button type="button" className="btn btn-outline" onClick={openAccount}>
                {T.board.account}
              </button>
            )}
          </div>
        )}
        <Missing items={missingItems(total.quality.missing_es ?? [])} onOpen={onOpenExpenses} />
        {sold && (
          <div className="board-charts">
            {periods.length > 1 && (
              <LinesChart
                key={key}
                before={points && { dates: datesText(lineDates), points }}
                periods={periods}
                unit={unit}
                today={today}
                onOpen={(p) => {
                  setOpened(p.start);
                }}
              />
            )}
            <CostsRing
              costs={costs(total.lines)}
              colors={colors}
              against={against}
              onOpen={setOpened}
            />
          </div>
        )}
        {byDay === null && period === 'month' && <DetailError onRetry={reload} />}
        <DailyEntry admin={admin} onOpen={onDaily} />
        {goals.data !== null && (
          <GoalsCard
            bars={goalBars}
            period={goalPeriod}
            goals={goalBars.map((b) =>
              goals.data === null
                ? null
                : dayGoal(b.date, goals.data.weeks, goals.data.closed, place),
            )}
            onEdit={
              roleHasPermission(admin.role, 'finance.write')
                ? () => {
                    setEditing(true);
                  }
                : undefined
            }
          />
        )}
        <LostMoney lost={lost} locations={locations} today={today} onInventory={onInventory} />
        {dashboard === null ? (
          <DetailError onRetry={reload} />
        ) : (
          sold && <BestWorstDishes d={dashboard} />
        )}
        {account !== '' && (
          <AccountPanel
            admin={admin}
            total={total}
            against={before === null ? null : against}
            note={note}
            dashboard={dashboard}
            onClose={() => {
              setAccount('');
            }}
          />
        )}
        {openedCost !== undefined && (
          <CostPanel
            cost={openedCost}
            total={total}
            periods={periods}
            unit={unit}
            today={today}
            onClose={close}
          />
        )}
        {openedPeriod !== undefined && (
          <PeriodPanel
            admin={admin}
            place={place}
            period={openedPeriod}
            before={points?.[periods.indexOf(openedPeriod)] ?? null}
            unit={unit}
            onClose={close}
            onOpenExpenses={onOpenExpenses}
          />
        )}
      </>
    );
  };

  return (
    <div className="finance">
      <DateRow
        today={today}
        period={{
          value: period,
          shortcuts: PERIODS,
          range,
          onPick: (next) => {
            pickPeriod(next, next === 'custom' ? range : null);
          },
          onRange: (r) => {
            pickPeriod('custom', r);
          },
        }}
        compare={{
          on: mode !== null,
          onToggle: (on) => {
            compareWith(on ? 'previous' : null);
          },
          note,
          value: mode ?? 'previous',
          shortcuts: MODES,
          range: compared,
          onPick: (next) => {
            compareWith(next, next === 'custom' ? compared : null);
          },
          onRange: (r) => {
            compareWith('custom', r);
          },
        }}
      >
        {status !== 'online' && <span className="chip chip-warn">{T.offline}</span>}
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
      </DateRow>
      {current !== null ? (
        board(current)
      ) : failed !== null ? (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {failed}
          </p>
          <button type="button" className="btn btn-outline" onClick={reload}>
            {T.retry}
          </button>
        </div>
      ) : (
        <div className="finance-skeleton" role="status" aria-label={T.loading}>
          <span className="finance-bone" />
          <span className="finance-bone finance-bone-hero" />
          <span className="finance-bone" />
          <span className="finance-bone" />
        </div>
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

/** A part of the screen that could not be read: the rest stays. */
function DetailError({ onRetry }: { onRetry: () => void }) {
  return (
    <p className="finance-detail-error" role="status">
      {T.detailError} ·{' '}
      <button type="button" className="finance-missing-link" onClick={onRetry}>
        {T.retry}
      </button>
    </p>
  );
}
