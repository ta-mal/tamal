import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { Expense, ExpenseCategory, PaymentMethod, Supplier } from '@tamal/api-client';
import { formatCentavos } from '../../../../strings';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { useServerData } from '../../../admin/kit';
import { useBusinessDate } from '../businessDay';
import { periodRange } from '../summary';
import { ExpenseSheet } from './ExpenseSheet';
import { ReceiptViewer } from './ReceiptViewer';
import { Icon } from '../../../../ui/Icon';
import { EXPENSES_ES as T } from './expensesStrings';
import { canRecordExpense, METHOD_NAMES, newestFirst } from './expenses';
import './expenses.css';

/** Days back to learn which categories are used most. */
const RANKING_DAYS = 90;
const RANKING_PAGES = 2;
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
  month: Expense[];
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
  const today = useBusinessDate();
  const monthStart = useMemo(() => periodRange('month', today).start, [today]);
  const canWrite = canRecordExpense(admin.role);
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState('');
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

  const fetchIt = useCallback(async (): Promise<Loaded> => {
    const [month, categories, suppliers] = await Promise.all([
      api.listAll('listExpenses', { query: { start: monthStart, end: today, limit: 200 } }),
      api.listAll('listExpenseCategories'),
      // the supplier is optional: a person without access to them still records the expense
      api.listAll('listSuppliers').catch(() => [] as Supplier[]),
    ]);
    return { month, categories, suppliers };
  }, [api, monthStart, today]);
  const { data, failed, reload, change } = useServerData(
    fetchIt,
    `${monthStart}:${today}`,
    onExpired,
    T.error,
  );

  useEffect(() => {
    if (toast === '') return;
    const id = setTimeout(() => {
      setToast('');
    }, TOAST_MS);
    return () => {
      clearTimeout(id);
    };
  }, [toast]);

  const names = useMemo(() => new Map((data?.categories ?? []).map((c) => [c.id, c.name])), [data]);
  const month = useMemo(
    () => newestFirst((data?.month ?? []).filter((e) => e.business_date >= monthStart)),
    [data, monthStart],
  );
  const methodName = (m: PaymentMethod) => METHOD_NAMES[m];

  const newButton = (
    <button
      type="button"
      className="btn btn-primary expenses-new"
      disabled={data === null}
      onClick={() => {
        setShownSample(sample);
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
              {e.receipt_file_id == null ? (
                <span aria-hidden="true" />
              ) : (
                <button
                  type="button"
                  className="expenses-photo"
                  aria-label={T.photo.open}
                  onClick={() => {
                    setViewing(e.receipt_file_id ?? null);
                  }}
                >
                  <Icon name="camera" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && data !== null && (
        <ExpenseSheet
          admin={admin}
          data={{ ...data, recent: shownSample }}
          today={today}
          onClose={() => {
            setOpen(false);
          }}
          onSaved={(made, options) => {
            change((d) => ({
              ...d,
              month: [made, ...d.month.filter((e) => e.id !== made.id)],
            }));
            if (options?.keepOpen !== true) setOpen(false);
            setToast(T.saved);
          }}
          onDuplicate={() => {
            // the first try did reach the server: show what it stored
            setOpen(false);
            setToast(T.duplicate);
            reload();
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
      {/* the glass pane would hold a fixed child inside itself: these go to the page */}
      {canWrite && phone && createPortal(newButton, document.body)}
      {createPortal(
        <p className="expense-toast" role="status" data-empty={toast === ''}>
          {toast}
        </p>,
        document.body,
      )}
    </div>
  );
}
