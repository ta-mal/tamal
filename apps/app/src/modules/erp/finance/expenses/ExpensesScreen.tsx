import { useShowBranch } from '../../../../shell/branch';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { Expense, ExpenseCategory, PaymentMethod, Supplier } from '@tamal/api-client';
import { formatCentavos } from '../../../../strings';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { useServerData } from '../../../admin/kit';
import { useBusinessDate } from '../businessDay';
import { periodRange } from '../summary';
import { ExpenseSheet } from './ExpenseSheet';
import { ReceiptViewer } from './ReceiptViewer';
import { GrowBar } from '../../../../ui/GrowBar';
import { Icon } from '../../../../ui/Icon';
import { EXPENSES_ES as T } from './expensesStrings';
import {
  canRecordExpense,
  categoryParts,
  clearNewExpense,
  METHOD_NAMES,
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
  // the list is of every branch
  useShowBranch(null);
  const today = useBusinessDate();
  const monthStart = useMemo(() => periodRange('month', today).start, [today]);
  const canWrite = canRecordExpense(admin.role);
  // "+ Nuevo gasto" on Resumen arrives with the form open (read on mount, the mark cleared after)
  const [open, setOpen] = useState(() => canWrite && newExpenseAsked());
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
    const closed = wasOpen.current && !open;
    wasOpen.current = open;
    if (closed && document.activeElement === document.body)
      newRef.current?.focus({ preventScroll: true });
  }, [open]);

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

  const names = useMemo(() => new Map((data?.categories ?? []).map((c) => [c.id, c.name])), [data]);
  const month = useMemo(
    () => newestFirst((data?.month ?? []).filter((e) => e.business_date >= monthStart)),
    [data, monthStart],
  );
  const parts = useMemo(() => categoryParts(month, data?.categories ?? []), [data, month]);
  const methodName = (m: PaymentMethod) => METHOD_NAMES[m];

  const newButton = (
    <button
      ref={newRef}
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
        <>
          <div className="expenses-split">
            <GrowBar parts={parts} max={parts.reduce((sum, p) => sum + p.value, 0)} />
            <ul aria-label={T.byCategory}>
              {parts.map((p) => (
                <li key={p.id}>
                  <i style={{ background: p.color }} aria-hidden="true" />
                  <span>{names.get(p.id) ?? T.unknownCategory}</span>
                  <b>{formatCentavos(p.value)}</b>
                </li>
              ))}
            </ul>
          </div>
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
        </>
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
            toast.success(T.saved);
          }}
          onDuplicate={() => {
            // the first try did reach the server: show what it stored
            setOpen(false);
            toast(T.duplicate);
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
      {/* the sheet could hold a fixed child inside itself: these go to the page */}
      {canWrite && phone && createPortal(newButton, document.body)}
    </div>
  );
}
