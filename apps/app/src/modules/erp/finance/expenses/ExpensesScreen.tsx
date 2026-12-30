import { useShowBranch } from '../../../../shell/branch';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { Expense, ExpenseCategory, PaymentMethod, Supplier } from '@tamal/api-client';
import { formatCentavos } from '../../../../strings';
import { useUrlParam } from '../../../../useUrlParam';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { useServerData } from '../../../admin/kit';
import { useBusinessDate } from '../businessDay';
import { datesText } from '../periods';
import { type DateRange, periodRange } from '../summary';
import { ExpenseFilters } from './ExpenseFilters';
import { ExpenseSheet } from './ExpenseSheet';
import { ReceiptViewer } from './ReceiptViewer';
import { CategoryBar } from '../../../../ui/CategoryBar';
import { CategoryChip } from '../../../../ui/CategoryChip';
import { Icon } from '../../../../ui/Icon';
import { MovingRows } from '../../../../ui/MovingRows';
import { EXPENSES_ES as T } from './expensesStrings';
import {
  canRecordExpense,
  categoryColor,
  categoryParts,
  clearNewExpense,
  filterDay,
  filterRange,
  METHOD_NAMES,
  METHODS,
  newExpenseAsked,
  newestFirst,
} from './expenses';
import './expenses.css';
import { toast } from 'sonner';

/** Days back to learn which categories are used most. */
const RANKING_DAYS = 90;
const RANKING_PAGES = 2;

const PHONE = '(max-width: 719px)';
const onPhone = () => window.matchMedia(PHONE).matches;
const watchPhone = (cb: () => void) => {
  const q = window.matchMedia(PHONE);
  q.addEventListener('change', cb);
  return () => {
    q.removeEventListener('change', cb);
  };
};

const anyText = (raw: string): string => raw;
const ALL_METHODS = Object.keys(METHOD_NAMES) as PaymentMethod[];
const methodOf = (raw: string): PaymentMethod | null => ALL_METHODS.find((m) => m === raw) ?? null;

interface Loaded {
  /** The dates that were asked for: while others load, the screen still says these. */
  range: DateRange;
  expenses: Expense[];
  categories: ExpenseCategory[];
  suppliers: Supplier[];
}

const monthDay = (iso: string) => {
  const [, m = 1, d = 1] = iso.split('-').map(Number);
  return `${String(d)} ${['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'][m - 1] ?? ''}`;
};

/** The year of a day, when it is not this one. */
const otherYear = (iso: string, today: string) =>
  iso.slice(0, 4) === today.slice(0, 4) ? '' : iso.slice(0, 4);

function daysBefore(iso: string, days: number): string {
  const [y = 0, m = 1, d = 1] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10);
}

/**
 * Finanzas › Gastos y nómina (#1115, #2060): what was spent in some dates, its total by category,
 * and "Nuevo gasto" for whoever holds `finance.write`, who also opens an expense to change it.
 * The filters live in the address bar. The dates are asked of the API, which gives a page of the
 * list at a time and no total: every page is read before a figure shows.
 */
export function ExpensesScreen({ admin }: { admin: AdminContextValue }) {
  const { api, onExpired } = admin;
  // the list is of every branch
  useShowBranch(null);
  const today = useBusinessDate();
  const month = useMemo(() => ({ ...periodRange('month', today), end: today }), [today]);
  const [from, setFrom] = useUrlParam('gastos_desde', filterDay, '');
  const [to, setTo] = useUrlParam('gastos_hasta', filterDay, '');
  const [wantedCategory, setCategory] = useUrlParam('gastos_tipo', anyText, '');
  const [method, setMethod] = useUrlParam<PaymentMethod | ''>('gastos_pago', methodOf, '');
  const { start, end } = filterRange(from, to, month);
  const canWrite = canRecordExpense(admin.role);
  // "+ Nuevo gasto" on Resumen arrives with the form open (read on mount, the mark cleared after)
  const [open, setOpen] = useState<'new' | Expense | null>(() =>
    canWrite && newExpenseAsked() ? 'new' : null,
  );
  /** The last one saved, until a filter changes: the filters can be hiding it. */
  const [saved, setSaved] = useState<Expense | null>(null);
  useEffect(clearNewExpense, []);
  const [viewing, setViewing] = useState<string | null>(null);
  // the category ranking reads a small sample (two pages), apart from the list
  const [sample, setSample] = useState<Expense[]>([]);
  const [shownSample, setShownSample] = useState<Expense[]>([]);
  useEffect(() => {
    const live = { on: true };
    void (async () => {
      try {
        const rows: Expense[] = [];
        let n = 0;
        for await (const page of api.pages('listExpenses', {
          query: { start: daysBefore(today, RANKING_DAYS), end: today, limit: 200 },
        })) {
          rows.push(...page.items);
          if (++n >= RANKING_PAGES) break;
        }
        if (live.on) setSample(rows);
      } catch {
        // without a sample the chips keep the API's order
      }
    })();
    return () => {
      live.on = false;
    };
  }, [api, today]);
  const phone = useSyncExternalStore(watchPhone, onPhone);
  // Turning the phone moves "Nuevo gasto" to another place, so the one that opened the form is gone
  const newRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    const closed = wasOpen.current !== null && open === null;
    wasOpen.current = open;
    if (closed && document.activeElement === document.body)
      newRef.current?.focus({ preventScroll: true });
  }, [open]);

  const fetchIt = useCallback(async (): Promise<Loaded> => {
    const [expenses, categories, suppliers] = await Promise.all([
      api.listAll('listExpenses', { query: { start, end, limit: 200 } }),
      // the archived ones too: their expenses keep their name and colour
      api.listAll('listExpenseCategories', { query: { include_inactive: true } }),
      // the supplier is optional: a person without access to them still records the expense
      api
        .listAll('listSuppliers', { query: { include_inactive: true } })
        .catch(() => [] as Supplier[]),
    ]);
    return { range: { start, end }, expenses, categories, suppliers };
  }, [api, start, end]);
  const { data, failed, reload, change } = useServerData(
    fetchIt,
    `${start}:${end}`,
    onExpired,
    T.error,
  );

  const categories = useMemo(() => new Map(data?.categories.map((c) => [c.id, c])), [data]);
  // one the restaurant does not have is every category, silently
  const category = categories.has(wantedCategory) ? wantedCategory : '';
  const inDates = useMemo(
    () =>
      newestFirst(data?.expenses ?? []).filter(
        (e) =>
          data !== null && e.business_date >= data.range.start && e.business_date <= data.range.end,
      ),
    [data],
  );
  const paid = useMemo(
    () => (method === '' ? inDates : inDates.filter((e) => e.payment_method === method)),
    [inDates, method],
  );
  const parts = useMemo(() => categoryParts(paid, data?.categories ?? []), [data, paid]);
  const listed = useMemo(
    () => (category === '' ? paid : paid.filter((e) => e.category_id === category)),
    [paid, category],
  );
  const loading = data !== null && (data.range.start !== start || data.range.end !== end);
  const thisMonth = data?.range.start === month.start && data.range.end === month.end;
  const filtered = from !== '' || to !== '' || category !== '' || method !== '';
  const hidden = saved !== null && !loading && !listed.some((e) => e.id === saved.id);
  const methodName = method === '' ? '' : METHOD_NAMES[method];
  const title =
    (thisMonth || data === null ? T.monthTitle : T.rangeTitle(datesText(data.range))) +
    (methodName === '' ? '' : `, ${methodName.toLowerCase()}`);

  const filterBy = (set: () => void) => {
    setSaved(null);
    set();
  };
  const setRange = (next: DateRange) => {
    // both or none: one alone would mean other dates next month
    const isMonth = next.start === month.start && next.end === month.end;
    setFrom(isMonth ? '' : next.start);
    setTo(isMonth ? '' : next.end);
  };

  const newButton = (
    <button
      ref={newRef}
      type="button"
      className="btn btn-primary expenses-new"
      disabled={data === null}
      onClick={() => {
        setShownSample(sample);
        setOpen('new');
      }}
    >
      + {T.newExpense}
    </button>
  );

  return (
    <div className="expenses">
      <div className="expenses-head">
        <ExpenseFilters
          range={{ start, end }}
          category={category}
          categories={(data?.categories ?? [])
            .filter(
              (c) =>
                c.is_active !== false ||
                c.id === category ||
                inDates.some((e) => e.category_id === c.id),
            )
            .map((c) => ({ value: c.id, label: c.name }))}
          method={method}
          methods={[
            ...METHODS,
            // the ones nobody records here, when some expense was paid so
            ...ALL_METHODS.filter(
              (m) =>
                !METHODS.some((each) => each.value === m) &&
                (m === method || inDates.some((e) => e.payment_method === m)),
            ).map((value) => ({ value, label: METHOD_NAMES[value] })),
          ]}
          active={filtered}
          onRange={(next) => {
            filterBy(() => {
              setRange(next);
            });
          }}
          onCategory={(id) => {
            filterBy(() => {
              setCategory(id);
            });
          }}
          onMethod={(next) => {
            filterBy(() => {
              setMethod(methodOf(next) ?? '');
            });
          }}
          onClear={() => {
            // `saved` stays: its date can still be out of the list
            setRange(month);
            setCategory('');
            setMethod('');
          }}
        />
        {canWrite && !phone && newButton}
      </div>
      {hidden && (
        <p className="notice" role="status">
          {saved.business_date < start || saved.business_date > end
            ? T.otherDates(
                formatCentavos(saved.amount),
                `${monthDay(saved.business_date)} ${otherYear(saved.business_date, today)}`.trim(),
              )
            : T.hidden(formatCentavos(saved.amount))}
        </p>
      )}
      {failed !== null && (data === null || loading) ? (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {failed}
          </p>
          <button type="button" className="btn btn-outline" onClick={reload}>
            {T.retry}
          </button>
        </div>
      ) : data === null ? (
        <p className="hint" role="status">
          {T.loading}
        </p>
      ) : (
        <div className="expenses-sheet" aria-busy={loading}>
          <CategoryBar
            title={title}
            label={T.byCategory}
            parts={parts}
            only={category === '' ? undefined : category}
          />
          <MovingRows of={listed}>
            {listed.length === 0 ? (
              <p className="expenses-none" role="status">
                {filtered ? T.noneFiltered : T.empty}
              </p>
            ) : (
              <>
                <div className="expense-row expense-columns" aria-hidden="true">
                  <span>{T.columns.date}</span>
                  <span>{T.columns.what}</span>
                  <span>{T.columns.method}</span>
                  <span>{T.columns.amount}</span>
                </div>
                <ul className="expenses-table" aria-label={thisMonth ? T.list : title}>
                  {listed.map((e) => (
                    <ExpenseRow
                      key={e.id}
                      expense={e}
                      year={otherYear(e.business_date, today)}
                      category={categories.get(e.category_id)}
                      onOpen={
                        canWrite
                          ? () => {
                              setShownSample(sample);
                              setOpen(e);
                            }
                          : undefined
                      }
                      onPhoto={setViewing}
                    />
                  ))}
                </ul>
                <p className="expenses-total" data-row="total">
                  <span>
                    {category === '' ? T.total : T.totalOf(categories.get(category)?.name ?? '')}
                  </span>
                  <b>{formatCentavos(listed.reduce((sum, e) => sum + e.amount, 0))}</b>
                </p>
              </>
            )}
          </MovingRows>
        </div>
      )}
      {open !== null && data !== null && (
        <ExpenseSheet
          expense={open === 'new' ? undefined : open}
          admin={admin}
          data={{ ...data, recent: shownSample }}
          today={today}
          onClose={() => {
            setOpen(null);
          }}
          onSaved={(made, options) => {
            change((d) => ({
              ...d,
              expenses: [made, ...d.expenses.filter((e) => e.id !== made.id)],
            }));
            setSaved(made);
            if (options?.keepOpen !== true) setOpen(null);
            toast.success(T.saved);
          }}
          onDuplicate={() => {
            // the first try did reach the server: show what it stored
            setOpen(null);
            toast(T.duplicate);
            reload();
          }}
          onStale={reload}
          onCategory={(made) => {
            change((d) => ({
              ...d,
              categories: [...d.categories.filter((c) => c.id !== made.id), made],
            }));
          }}
        />
      )}
      {viewing !== null && (
        <ReceiptViewer
          admin={admin}
          fileId={viewing}
          onClose={() => {
            setViewing(null);
          }}
        />
      )}
      {/* the sheet could hold a fixed child inside itself: these go to the page */}
      {canWrite && phone && createPortal(newButton, document.body)}
    </div>
  );
}

function ExpenseRow({
  expense: e,
  year,
  category,
  onOpen,
  onPhoto,
}: {
  expense: Expense;
  /** Of an expense of another year. */
  year: string;
  category: ExpenseCategory | undefined;
  /** Only for whoever may change it. */
  onOpen: (() => void) | undefined;
  onPhoto: (fileId: string) => void;
}) {
  const photo = e.receipt_file_id ?? null;
  const what = (
    <>
      {(e.description ?? '') !== '' && <b>{e.description}</b>}
      <CategoryChip name={category?.name ?? T.unknownCategory} color={categoryColor(category)} />
    </>
  );
  return (
    <li className="expense-row" data-row={e.id}>
      <span className="expense-date">
        {monthDay(e.business_date)}
        {year !== '' && <small> {year}</small>}
      </span>
      {onOpen === undefined ? (
        <span className="expense-what">{what}</span>
      ) : (
        <button type="button" className="expense-what" onClick={onOpen}>
          {what}
        </button>
      )}
      <span className="expense-method">{METHOD_NAMES[e.payment_method]}</span>
      <span className="expense-money">{formatCentavos(e.amount)}</span>
      {photo !== null && (
        <button
          type="button"
          className="expenses-photo"
          aria-label={T.photo.open}
          onClick={() => {
            onPhoto(photo);
          }}
        >
          <Icon name="camera" />
        </button>
      )}
    </li>
  );
}
