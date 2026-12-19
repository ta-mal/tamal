import { useCallback, useId, useMemo, useState } from 'react';
import type {
  ExpenseCategory,
  IncomeStatement,
  PayrollEntry,
  RecurringExpense,
} from '@tamal/api-client';
import { formatCentavos } from '../../../../strings';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { useServerData } from '../../../admin/kit';
import { useBusinessDate } from '../businessDay';
import { canRecordExpense } from './expenses';
import { FixedCostSheet } from './FixedCostsList';
import { LEDGER_ES as T } from './ledgerStrings';
import {
  activeIn,
  fixedCostPrefill,
  missingFixedCosts,
  missingPayroll,
  monthEnd,
  monthLabel,
  monthStart,
  monthTotal,
  monthWeeks,
  shiftMonth,
  type FixedCostGap,
  type Week,
} from './month';
import { PayrollSheet } from './PayrollList';
import { periodLabel } from './payroll';
import './month.css';

const ALL = '';

interface Loaded {
  key: string;
  payroll: PayrollEntry[];
  costs: RecurringExpense[];
  categories: ExpenseCategory[];
  /** Null when only the statement could not load: the rows still show. */
  statement: IncomeStatement | null;
}

type Adding = { kind: 'payroll'; place: string; week: Week } | { kind: 'fixed'; gap: FixedCostGap };

/**
 * Finanzas › Gastos y nómina › El mes (#1118): per branch, the payroll weeks and the fixed costs of
 * one month with a "Falta" where nothing is recorded, and what the month cost. "Te faltan N cosas"
 * is the API's own count (the same statement the Resumen reads); the rows are worked out in `month.ts`.
 */
export function MonthView({ admin }: { admin: AdminContextValue }) {
  const { api, onExpired, locations } = admin;
  const today = useBusinessDate();
  const canWrite = canRecordExpense(admin.role);
  const ids = useId();
  const [back, setBack] = useState(0);
  const [place, setPlace] = useState(ALL);
  const [adding, setAdding] = useState<Adding | null>(null);
  const [toast, setToast] = useState('');
  const month = shiftMonth(monthStart(today), -back);
  const weeks = useMemo(() => monthWeeks(month, today), [month, today]);
  const key = `${month}:${place}`;

  const fetchIt = useCallback(async (): Promise<Loaded> => {
    // the same window as the Resumen's "Mes": the 1st up to today, or the whole month once over
    const end = monthEnd(month) < today ? monthEnd(month) : today;
    const [payroll, costs, categories, statement] = await Promise.allSettled([
      api.listAll('listPayrollEntries', {
        query: { start: weeks[0]?.start ?? month, end: monthEnd(month), limit: 200 },
      }),
      api.listAll('listRecurringExpenses', { query: { limit: 200 } }),
      api.listAll('listExpenseCategories'),
      api.call('getIncomeStatement', {
        query: {
          start: month,
          end,
          granularity: 'total',
          ...(place === ALL ? {} : { location_id: place }),
        },
      }),
    ]);
    if (payroll.status === 'rejected') throw payroll.reason;
    if (costs.status === 'rejected') throw costs.reason;
    if (categories.status === 'rejected') throw categories.reason;
    return {
      key,
      payroll: payroll.value,
      costs: costs.value,
      categories: categories.value,
      statement: statement.status === 'fulfilled' ? statement.value : null,
    };
  }, [api, month, today, weeks, place, key]);
  const { data, failed, reload, change } = useServerData(fetchIt, key, onExpired, T.month.error);
  const current = data !== null && data.key === key ? data : null;

  const shown = place === ALL ? locations : locations.filter((l) => l.id === place);
  const rows = current === null ? [] : missingPayroll(shown, weeks, current.payroll);
  const gaps =
    current === null
      ? []
      : missingFixedCosts(locations, current.costs, month).filter(
          (g) => place === ALL || g.locationId === place,
        );
  const costsOf = (id: string) =>
    (current?.costs ?? []).filter((c) => c.location_id === id && activeIn(c, month));
  const sentences = current?.statement?.total.quality.missing_es ?? [];
  const placeName = (id: string) => locations.find((l) => l.id === id)?.name ?? '';
  const categoryName = (id: string) => current?.categories.find((c) => c.id === id)?.name ?? '';

  return (
    <div className="month">
      <div className="month-head">
        <button
          type="button"
          className="month-step"
          aria-label={T.month.prevMonth}
          onClick={() => {
            setBack(back + 1);
          }}
        >
          ‹
        </button>
        <h3 className="month-title">{monthLabel(month)}</h3>
        <button
          type="button"
          className="month-step"
          aria-label={T.month.nextMonth}
          disabled={back === 0}
          onClick={() => {
            setBack(back - 1);
          }}
        >
          ›
        </button>
      </div>
      {locations.length > 1 && (
        <div className="field">
          <label htmlFor={`${ids}-place`}>{T.common.place}</label>
          <select
            id={`${ids}-place`}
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
        </div>
      )}
      {failed !== null && current === null ? (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {failed}
          </p>
          <button type="button" className="btn btn-outline" onClick={reload}>
            {T.retry}
          </button>
        </div>
      ) : current === null ? (
        <p className="hint" role="status">
          {T.month.loading}
        </p>
      ) : (
        <>
          {current.statement !== null &&
            (sentences.length > 0 ? (
              <section className="finance-missing" aria-label={T.month.missing(sentences.length)}>
                <p className="finance-missing-title">
                  {T.month.missing(sentences.length)}{' '}
                  <span className="finance-review">· {T.month.review}</span>
                </p>
                <ul>
                  {sentences.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </section>
            ) : (
              <p className="hint" role="status">
                {T.month.nothingMissing}
              </p>
            ))}

          <section className="month-card" aria-labelledby={`${ids}-payroll`}>
            <div className="month-card-head">
              <h4 id={`${ids}-payroll`}>{T.month.payroll}</h4>
              <span>{T.month.perWeek}</span>
            </div>
            <div className="month-branches">
              {rows.map((r) => (
                <div
                  key={r.place.id}
                  role="group"
                  aria-label={r.place.name}
                  className="month-branch"
                >
                  <p className="month-branch-name">{r.place.name}</p>
                  <ul>
                    {r.cells.map((c) => {
                      const label = periodLabel(c.week.start, c.week.end);
                      return (
                        <li
                          key={c.week.start}
                          className="month-row"
                          data-missing={c.entry === null}
                        >
                          <span>{label}</span>
                          {c.entry !== null ? (
                            <span className="month-amount">{formatCentavos(c.entry.amount)}</span>
                          ) : (
                            <span className="month-gap">
                              <span className="month-falta">{T.month.falta}</span>
                              {canWrite && (
                                <button
                                  type="button"
                                  className="month-capture"
                                  aria-label={T.month.forWeek(label, r.place.name)}
                                  onClick={() => {
                                    setAdding({ kind: 'payroll', place: r.place.id, week: c.week });
                                  }}
                                >
                                  {T.month.capture}
                                </button>
                              )}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </section>

          <section className="month-card" aria-labelledby={`${ids}-fixed`}>
            <div className="month-card-head">
              <h4 id={`${ids}-fixed`}>{T.month.fixed}</h4>
              <span>{T.month.fixedNote}</span>
            </div>
            {shown.every((l) => costsOf(l.id).length === 0) && gaps.length === 0 ? (
              <p className="hint month-pad">{T.month.noFixed}</p>
            ) : (
              <ul>
                {shown.flatMap((l) =>
                  costsOf(l.id).map((c) => (
                    <li key={c.id} className="month-row">
                      <span className="month-what">
                        <span>
                          {c.name} · {l.name}
                        </span>
                        <small>{categoryName(c.category_id)}</small>
                      </span>
                      <span className="month-amount">{formatCentavos(c.amount)}</span>
                    </li>
                  )),
                )}
                {gaps.map((g) => (
                  <li key={`${g.locationId}:${g.name}`} className="month-row" data-missing="true">
                    <span className="month-what">
                      <span>
                        {g.name} · {placeName(g.locationId)}
                      </span>
                      <span className="month-falta">{T.month.falta}</span>
                    </span>
                    {canWrite && (
                      <button
                        type="button"
                        className="month-capture"
                        aria-label={T.month.forCost(g.name, placeName(g.locationId))}
                        onClick={() => {
                          setAdding({ kind: 'fixed', gap: g });
                        }}
                      >
                        {T.month.add}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {current.statement !== null && (
            <section className="month-card month-total" aria-labelledby={`${ids}-total`}>
              <h4 id={`${ids}-total`}>{T.month.totalTitle}</h4>
              <dl>
                <div>
                  <dt>{T.month.expenses}</dt>
                  <dd className="month-amount">
                    {formatCentavos(current.statement.total.lines.expenses)}
                  </dd>
                </div>
                <div>
                  <dt>{T.month.payroll}</dt>
                  <dd className="month-amount">
                    {formatCentavos(current.statement.total.lines.payroll)}
                  </dd>
                </div>
                <div className="month-total-sum">
                  <dt>{T.month.total}</dt>
                  <dd className="month-amount" data-testid="month-total">
                    {formatCentavos(monthTotal(current.statement.total.lines))}
                  </dd>
                </div>
              </dl>
            </section>
          )}
        </>
      )}
      {adding?.kind === 'payroll' && (
        <PayrollSheet
          admin={admin}
          today={today}
          row={null}
          prefill={{ place: adding.place, start: adding.week.start, end: adding.week.end }}
          onClose={() => {
            setAdding(null);
          }}
          onReload={() => {
            setAdding(null);
            reload();
          }}
          onSaved={(made) => {
            // the API's own row clears the Falta, with no second read
            change((d) => ({ ...d, payroll: [made, ...d.payroll] }));
            setAdding(null);
            setToast(T.payroll.saved);
          }}
        />
      )}
      {adding?.kind === 'fixed' && current !== null && (
        <FixedCostSheet
          admin={admin}
          today={today}
          categories={current.categories}
          row={null}
          prefill={fixedCostPrefill(adding.gap)}
          onClose={() => {
            setAdding(null);
          }}
          onReload={() => {
            setAdding(null);
            reload();
          }}
          onSaved={(made) => {
            change((d) => ({ ...d, costs: [...d.costs, made] }));
            setAdding(null);
            setToast(T.fixed.saved);
          }}
        />
      )}
      <p className="expense-toast" role="status" data-empty={toast === ''}>
        {toast}
      </p>
    </div>
  );
}
