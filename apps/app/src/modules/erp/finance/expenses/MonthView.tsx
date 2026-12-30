import { useShowBranch } from '../../../../shell/branch';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import type { ChartColors, ExpenseCategory, PayrollEntry } from '@tamal/api-client';
import { formatCentavos } from '../../../../strings';
import { CategoryBar } from '../../../../ui/CategoryBar';
import { CategoryChip } from '../../../../ui/CategoryChip';
import { Icon } from '../../../../ui/Icon';
import { MovingRows } from '../../../../ui/MovingRows';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { useServerData } from '../../../admin/kit';
import { useBusinessDate } from '../businessDay';
import { canRecordExpense, categoryParts } from './expenses';
import { Columns, ReadFailed, What } from './LedgerParts';
import { LEDGER_ES as T } from './ledgerStrings';
import {
  type FixedRow,
  fixedOfMonth,
  type Gap,
  missingPayroll,
  monthEnd,
  monthLabel,
  monthName,
  monthStart,
  payrollOf,
  shiftMonth,
} from './month';
import { CaptureButton, PayrollSheet } from './PayrollList';
import { addDays, periodLabel } from './payroll';
import './fixedCosts.css';
import { toast } from 'sonner';

const ALL = '';
/** Those of a new restaurant, when its settings cannot be read. */
const STARTER: Pick<ChartColors, 'payroll' | 'fixed_costs' | 'expenses'> = {
  payroll: 'lila',
  fixed_costs: 'amarillo',
  expenses: 'celeste',
};

interface Loaded {
  month: string;
  place: string;
  payroll: PayrollEntry[];
  gaps: Gap[];
  fixed: FixedRow[];
  /** What was spent in each category, and in how many expenses. */
  expenses: { id: string; name: string; amount: number; count: number }[];
  colors: typeof STARTER;
}

/**
 * Finanzas › El mes (#1118, #2061): all that was paid in a month, in one list, and its total by
 * payroll, fixed costs and expenses. Payroll counts in the month it ends in, as in Nómina; the
 * fixed costs, by the days so far, are the income statement's.
 */
export function MonthView({ admin }: { admin: AdminContextValue }) {
  const { api, onExpired, locations } = admin;
  const today = useBusinessDate();
  const canWrite = canRecordExpense(admin.role);
  const [back, setBack] = useState(0);
  const [place, setPlace] = useState(ALL);
  useShowBranch(locations.find((l) => l.id === place)?.name ?? null);
  const [adding, setAdding] = useState<Gap | null>(null);
  const month = shiftMonth(monthStart(today), -back);

  const fetchIt = useCallback(async (): Promise<Loaded> => {
    // the 1st up to today, or the whole month once over
    const last = monthEnd(month);
    const range = { start: month, end: last < today ? last : today };
    const where = place === ALL ? {} : { location_id: place };
    const [payroll, costs, categories, places, expenses, statement, colors] = await Promise.all([
      // from the week that ends on the 1st at the latest
      api.listAll('listPayrollEntries', {
        query: { start: addDays(month, -6), end: last, limit: 200, ...where },
      }),
      api.listAll('listRecurringExpenses', {
        query: { include_inactive: true, limit: 200, ...where },
      }),
      api.listAll('listExpenseCategories', { query: { include_inactive: true } }),
      api.listAll('listLocations'),
      api.listAll('listExpenses', { query: { ...range, limit: 200, ...where } }),
      api.call('getIncomeStatement', { query: { ...range, granularity: 'total', ...where } }),
      api.call('getSettings').then(
        (settings) => settings.chart_colors,
        () => STARTER,
      ),
    ]);
    const closed = new Map(places.map((l) => [l.id, l.closed_weekdays ?? []]));
    const shown = locations.filter((l) => place === ALL || l.id === place);
    return {
      month,
      place,
      payroll: payrollOf(payroll, month),
      gaps: missingPayroll(shown, payroll, month, today, closed),
      fixed: fixedOfMonth({
        said: statement.total.lines.expenses_by_category,
        expenses,
        costs,
        closed,
        range,
      }),
      expenses: byCategory(expenses, categories),
      colors,
    };
  }, [api, locations, month, today, place]);
  const { data, failed, reload } = useServerData(
    fetchIt,
    `${month}:${today}:${place}`,
    onExpired,
    T.month.error,
  );
  const loading = data !== null && (data.month !== month || data.place !== place);

  const parts = useMemo(() => {
    const sum = (rows: readonly { amount: number }[]) => rows.reduce((t, r) => t + r.amount, 0);
    const colors = data?.colors ?? STARTER;
    return {
      payroll: {
        id: 'payroll',
        name: T.month.payroll,
        value: sum(data?.payroll ?? []),
        color: `var(--palette-${colors.payroll})`,
      },
      fixed: {
        id: 'fixed',
        name: T.month.fixed,
        value: sum(data?.fixed ?? []),
        color: `var(--palette-${colors.fixed_costs})`,
      },
      expenses: {
        id: 'expenses',
        name: T.month.expenses,
        value: sum(data?.expenses ?? []),
        color: `var(--palette-${colors.expenses})`,
      },
    };
  }, [data]);
  const total = Object.values(parts).reduce((sum, p) => sum + p.value, 0);

  const row = (
    id: string,
    part: { name: string; color: string },
    name: string,
    detail: string,
    end: ReactNode,
    branch?: string | false,
  ) => (
    <li key={id} className="ledger-line is-month" data-row={id}>
      <What>
        <b>{name}</b>
        <CategoryChip name={part.name} color={part.color} />
        {branch && <small>{branch}</small>}
      </What>
      <span className="ledger-detail">{detail}</span>
      {end}
    </li>
  );
  const money = (amount: number) => <span className="expense-money">{formatCentavos(amount)}</span>;
  const branchOf = (id: string) =>
    data?.place === ALL && locations.length > 1 && locations.find((l) => l.id === id)?.name;

  return (
    <div className="expenses">
      <div className="expenses-head month-head">
        <div className="month-steps">
          <button
            type="button"
            className="btn btn-ghost"
            aria-label={T.month.prevMonth}
            onClick={() => {
              setBack(back + 1);
            }}
          >
            <Icon name="back" />
          </button>
          <h3 aria-live="polite">{monthLabel(month)}</h3>
          <button
            type="button"
            className="btn btn-ghost"
            aria-label={T.month.nextMonth}
            disabled={back === 0}
            onClick={() => {
              setBack(back - 1);
            }}
          >
            <Icon name="open" />
          </button>
        </div>
        {locations.length > 1 && (
          <label className="ledger-month field">
            <span className="sr-only">{T.common.place}</span>
            <select
              value={place}
              onChange={(e) => {
                setPlace(e.target.value);
              }}
            >
              <option value={ALL}>{T.month.allPlaces}</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {failed !== null && (
        <ReadFailed text={data === null || loading ? failed : T.stale} onRetry={reload} />
      )}
      {data === null || (failed !== null && loading) ? (
        failed === null && (
          <p className="hint" role="status">
            {T.month.loading}
          </p>
        )
      ) : (
        <div className="expenses-sheet" aria-busy={loading}>
          <CategoryBar
            title={T.month.title(monthName(data.month, today))}
            label={T.month.parts}
            parts={Object.values(parts)}
          />
          <MovingRows of={data}>
            {total === 0 && data.gaps.length === 0 ? (
              <p className="expenses-none" role="status">
                {T.month.empty}
              </p>
            ) : (
              <>
                <Columns look="is-month" names={Object.values(T.month.columns)} />
                <ul className="expenses-table" aria-label={T.month.list}>
                  {data.gaps.map((g) =>
                    row(
                      g.place.id + g.start,
                      parts.payroll,
                      periodLabel(g.start, g.end),
                      T.payroll.none,
                      canWrite && (
                        <CaptureButton
                          gap={g}
                          onClick={() => {
                            setAdding(g);
                          }}
                        />
                      ),
                      branchOf(g.place.id),
                    ),
                  )}
                  {data.payroll.map((p) =>
                    row(
                      p.id,
                      parts.payroll,
                      periodLabel(p.period_start, p.period_end),
                      p.area == null ? '' : T.payroll.areas[p.area],
                      money(p.amount),
                      branchOf(p.location_id),
                    ),
                  )}
                  {data.fixed.map((f) =>
                    row(
                      `fixed:${f.id}`,
                      parts.fixed,
                      f.name,
                      [
                        f.days !== null && T.month.days(...f.days),
                        f.monthly > 0 && T.month.monthly(formatCentavos(f.monthly)),
                      ]
                        .filter(Boolean)
                        .join(', '),
                      money(f.amount),
                    ),
                  )}
                  {data.expenses.map((e) =>
                    row(
                      `expenses:${e.id}`,
                      parts.expenses,
                      e.name,
                      T.month.count(e.count),
                      money(e.amount),
                    ),
                  )}
                </ul>
                <p className="ledger-line ledger-total is-month" data-row="total">
                  <span className="expense-what">{T.month.total}</span>
                  <b className="expense-money">{formatCentavos(total)}</b>
                </p>
              </>
            )}
          </MovingRows>
        </div>
      )}
      {adding !== null && (
        <PayrollSheet
          admin={admin}
          today={today}
          row={null}
          gap={adding}
          onClose={() => {
            setAdding(null);
          }}
          onReload={() => {
            setAdding(null);
            reload();
          }}
          onSaved={() => {
            setAdding(null);
            toast.success(T.payroll.saved);
            reload();
          }}
        />
      )}
    </div>
  );
}

function byCategory(
  expenses: readonly { category_id: string; amount: number }[],
  categories: readonly ExpenseCategory[],
): Loaded['expenses'] {
  return categoryParts(expenses, categories)
    .filter((c) => c.value > 0)
    .map((c) => ({
      id: c.id,
      name: c.name,
      amount: c.value,
      count: expenses.filter((e) => e.category_id === c.id).length,
    }));
}
