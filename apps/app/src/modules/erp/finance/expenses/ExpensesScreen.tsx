import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { Expense, ExpenseCategory, Supplier } from '@tamal/api-client';
import { formatCentavos } from '../../../../strings';
import { businessDate } from '../../../../local/orderDocs';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { useServerData } from '../../../admin/kit';
import { periodRange } from '../summary';
import { ExpenseSheet } from './ExpenseSheet';
import { EXPENSES_ES as T } from './expensesStrings';
import { canRecordExpense, METHODS, newestFirst } from './expenses';
import './expenses.css';

// shortcut: one zone and the default 05:00 cutoff for every branch, as in the Resumen
// (LocationRef carries neither); upgrade when it does, so each branch's own business day decides.
const ZONE = 'America/Mexico_City';
const CUTOFF = '05:00';
const todayDate = () => businessDate(new Date().toISOString(), ZONE, CUTOFF);
/** 90 days back, to learn which categories are used most. */
const RECENT_DAYS = 90;
const TOAST_MS = 4_000;

const PHONE = '(max-width: 719px)';
const onPhone = () => window.matchMedia(PHONE).matches;
const watchPhone = (cb: () => void) => {
  const q = window.matchMedia(PHONE);
  q.addEventListener('change', cb);
  return () => {
    q.removeEventListener('change', cb);
  };
};

interface Loaded {
  recent: Expense[];
  categories: ExpenseCategory[];
  suppliers: Supplier[];
}

const monthDay = (iso: string) => {
  const [, m = 1, d = 1] = iso.split('-').map(Number);
  return `${String(d)} ${['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'][m - 1] ?? ''}`;
};

function daysBefore(iso: string, days: number): string {
  const [y = 0, m = 1, d = 1] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10);
}

/**
 * Finanzas › Gastos y nómina (#1115): this month's expenses, newest first, and "Nuevo gasto" for
 * whoever holds `finance.write`. Reads `GET /v1/finance/expenses`; a saved expense goes to the top
 * of the list from the API's own answer.
 */
export function ExpensesScreen({ admin }: { admin: AdminContextValue }) {
  const { api, onExpired } = admin;
  const [today, setToday] = useState(todayDate);
  useEffect(() => {
    const id = setInterval(() => {
      setToday(todayDate());
    }, 60_000);
    return () => {
      clearInterval(id);
    };
  }, []);
  const monthStart = useMemo(() => periodRange('month', today).start, [today]);
  const canWrite = canRecordExpense(admin.role);
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState(false);
  const phone = useSyncExternalStore(watchPhone, onPhone);

  const fetchIt = useCallback(async (): Promise<Loaded> => {
    const [recent, categories, suppliers] = await Promise.all([
      api.listAll('listExpenses', {
        query: { start: daysBefore(today, RECENT_DAYS), end: today, limit: 200 },
      }),
      api.listAll('listExpenseCategories'),
      // the supplier is optional: a person without access to them still records the expense
      api.listAll('listSuppliers').catch(() => [] as Supplier[]),
    ]);
    return { recent, categories, suppliers };
  }, [api, today]);
  const { data, failed, reload, change } = useServerData(fetchIt, today, onExpired, T.error);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => {
      setToast(false);
    }, TOAST_MS);
    return () => {
      clearTimeout(id);
    };
  }, [toast]);

  const names = useMemo(() => new Map((data?.categories ?? []).map((c) => [c.id, c.name])), [data]);
  const month = useMemo(
    () => newestFirst((data?.recent ?? []).filter((e) => e.business_date >= monthStart)),
    [data, monthStart],
  );
  const methodName = (m: string) => METHODS.find((x) => x.value === m)?.label ?? m;

  const newButton = (
    <button
      type="button"
      className="btn btn-primary expenses-new"
      disabled={data === null}
      onClick={() => {
        setOpen(true);
      }}
    >
      + {T.newExpense}
    </button>
  );

  return (
    <div className="expenses">
      <div className="expenses-head">
        <h3 className="expenses-title">{T.monthTitle}</h3>
        {canWrite && !phone && newButton}
      </div>
      {failed !== null && data === null ? (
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
      ) : month.length === 0 ? (
        <p className="hint">{T.empty}</p>
      ) : (
        <ul className="expenses-list" aria-label={T.list}>
          {month.map((e) => (
            <li key={e.id} className="expenses-row">
              <span className="expenses-date">{monthDay(e.business_date)}</span>
              <span className="expenses-what">
                <span>{names.get(e.category_id) ?? T.unknownCategory}</span>
                <small>
                  {[methodName(e.payment_method), e.description].filter(Boolean).join(' · ')}
                </small>
              </span>
              <span className="expenses-amount">{formatCentavos(e.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      {open && data !== null && (
        <ExpenseSheet
          admin={admin}
          data={data}
          today={today}
          onClose={() => {
            setOpen(false);
          }}
          onSaved={(made) => {
            change((d) => ({ ...d, recent: [made, ...d.recent] }));
            setOpen(false);
            setToast(true);
          }}
        />
      )}
      {/* the glass pane would hold a fixed child inside itself: these go to the page */}
      {canWrite && phone && createPortal(newButton, document.body)}
      {toast &&
        createPortal(
          <p className="expense-toast" role="status">
            {T.saved}
          </p>,
          document.body,
        )}
    </div>
  );
}
