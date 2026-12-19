import { useCallback, useId, useMemo, useState } from 'react';
import {
  isApiError,
  newIdempotencyKey,
  type ExpenseCategory,
  type RecurringExpense,
} from '@tamal/api-client';
import { formatCentavos } from '../../../../strings';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { useServerData } from '../../../admin/kit';
import { useBusinessDate } from '../businessDay';
import { AmountField } from './AmountField';
import { canRecordExpense } from './expenses';
import { fixedCostCreateBody, fixedCostUpdateBody } from './fixedCosts';
import { failureOf, LedgerSheet, PlaceSelect, type SaveFailure } from './LedgerSheet';
import { LEDGER_ES as T } from './ledgerStrings';
import { shortDate } from './payroll';
import './fixedCosts.css';

interface Loaded {
  costs: RecurringExpense[];
  categories: ExpenseCategory[];
}

/** Finanzas › Gastos y nómina › Costos fijos (#1117): the costs running this month; add and edit for `finance.write`. */
export function FixedCosts({ admin }: { admin: AdminContextValue }) {
  const { api, onExpired, locations } = admin;
  const today = useBusinessDate();
  const canWrite = canRecordExpense(admin.role);
  const [editing, setEditing] = useState<RecurringExpense | 'new' | null>(null);
  const [toast, setToast] = useState('');

  const fetchIt = useCallback(async (): Promise<Loaded> => {
    const [costs, categories] = await Promise.all([
      api.listAll('listRecurringExpenses', { query: { limit: 200 } }),
      api.listAll('listExpenseCategories'),
    ]);
    return { costs, categories };
  }, [api]);
  const { data, failed, reload, change } = useServerData(fetchIt, today, onExpired, T.fixed.error);

  const categoryName = useMemo(
    () => new Map((data?.categories ?? []).map((c) => [c.id, c.name])),
    [data],
  );
  const placeName = (id: string) => locations.find((l) => l.id === id)?.name ?? '';
  const addButton = canWrite && (
    <button
      type="button"
      className="btn btn-primary"
      disabled={data === null}
      onClick={() => {
        setEditing('new');
      }}
    >
      + {T.fixed.add}
    </button>
  );

  return (
    <div className="expenses">
      <div className="expenses-head">
        <h3 className="expenses-title">{T.fixed.title}</h3>
        {data !== null && data.costs.length > 0 && addButton}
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
          {T.fixed.loading}
        </p>
      ) : data.costs.length === 0 ? (
        <div className="ledger-empty">
          <p className="hint">{T.fixed.empty}</p>
          {addButton}
        </div>
      ) : (
        <ul className="expenses-list ledger-list" aria-label={T.fixed.list}>
          {data.costs.map((c) => (
            <li key={c.id} className="ledger-row">
              <button
                type="button"
                className="ledger-row-main"
                disabled={!canWrite}
                onClick={() => {
                  setEditing(c);
                }}
              >
                <span className="expenses-what">
                  <span>{c.name}</span>
                  <small>
                    {[
                      categoryName.get(c.category_id) ?? T.fixed.unknownCategory,
                      placeName(c.location_id),
                      `${T.fixed.since} ${shortDate(c.starts_on)}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
                <span className="expenses-amount">{formatCentavos(c.amount)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {editing !== null && data !== null && (
        <FixedCostSheet
          admin={admin}
          today={today}
          categories={data.categories}
          row={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
          onReload={() => {
            setEditing(null);
            reload();
          }}
          onSaved={(made, replaced, restarted) => {
            change((d) => ({
              ...d,
              costs: replaced
                ? d.costs.map((c) => (c.id === made.id ? made : c))
                : [...d.costs, made],
            }));
            setEditing(null);
            setToast(T.fixed.saved);
            // an amount change starts a new row on the server: read the real list again
            if (restarted) reload();
          }}
        />
      )}
      <p className="expense-toast" role="status" data-empty={toast === ''}>
        {toast}
      </p>
    </div>
  );
}

export function FixedCostSheet({
  admin,
  today,
  categories,
  row,
  prefill,
  onClose,
  onReload,
  onSaved,
}: {
  admin: AdminContextValue;
  today: string;
  categories: readonly ExpenseCategory[];
  row: RecurringExpense | null;
  /** A new cost that starts with these (El mes: tapping a "Falta"). */
  prefill?: { name: string; cents: number; categoryId: string; place: string };
  onClose: () => void;
  onReload: () => void;
  onSaved: (made: RecurringExpense, replaced: boolean, restarted: boolean) => void;
}) {
  const { api, onExpired, locations } = admin;
  const ids = useId();
  const [name, setName] = useState(row?.name ?? prefill?.name ?? '');
  const [cents, setCents] = useState(row?.amount ?? prefill?.cents ?? 0);
  const [categoryId, setCategoryId] = useState(row?.category_id ?? prefill?.categoryId ?? '');
  const [place, setPlace] = useState(
    row?.location_id ?? prefill?.place ?? (locations.length === 1 ? (locations[0]?.id ?? '') : ''),
  );
  const [from, setFrom] = useState(row?.starts_on ?? today);
  const [endsOn, setEndsOn] = useState(row?.ends_on ?? '');
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [key] = useState(newIdempotencyKey);
  const active = categories.filter((c) => c.is_active !== false || c.id === row?.category_id);
  const ready = name.trim() !== '' && cents > 0 && categoryId !== '' && place !== '' && from !== '';

  const save = async () => {
    setSaving(true);
    setFailure(null);
    try {
      if (row === null) {
        const made = await api.call('createRecurringExpense', {
          body: fixedCostCreateBody({ name, cents, categoryId, place, from }),
          idempotencyKey: key,
        });
        onSaved(made, false, false);
      } else {
        const made = await api.call('updateRecurringExpense', {
          path: { id: row.id },
          body: fixedCostUpdateBody(row, { name, cents, categoryId, endsOn }),
        });
        onSaved(made, true, cents !== row.amount);
      }
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      else setFailure(failureOf(error));
      setSaving(false);
    }
  };

  return (
    <LedgerSheet
      title={row === null ? T.fixed.add : T.fixed.edit}
      ready={ready}
      saving={saving}
      failure={failure}
      onSave={() => {
        void save();
      }}
      onClose={onClose}
      onReload={onReload}
    >
      <div className="field">
        <label htmlFor={`${ids}-name`}>{T.fixed.name}</label>
        <input
          id={`${ids}-name`}
          type="text"
          maxLength={120}
          placeholder={T.fixed.namePlaceholder}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
      </div>
      <AmountField cents={cents} onChange={setCents} />
      <div className="field">
        <label htmlFor={`${ids}-cat`}>{T.fixed.category}</label>
        <select
          id={`${ids}-cat`}
          value={categoryId}
          onChange={(e) => {
            setCategoryId(e.target.value);
          }}
        >
          <option value="" disabled>
            {T.fixed.pickCategory}
          </option>
          {active.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>
      {(locations.length > 1 || row !== null) && (
        <PlaceSelect
          id={`${ids}-place`}
          locations={locations}
          value={place}
          disabled={row !== null}
          onChange={setPlace}
        />
      )}
      <div className="field">
        <label htmlFor={`${ids}-from`}>{T.fixed.from}</label>
        <input
          id={`${ids}-from`}
          type="date"
          value={from}
          disabled={row !== null}
          onChange={(e) => {
            setFrom(e.target.value);
          }}
        />
      </div>
      {row !== null && (
        <div className="field">
          <label htmlFor={`${ids}-ends`}>{T.fixed.endsOn}</label>
          <input
            id={`${ids}-ends`}
            type="date"
            value={endsOn}
            min={row.starts_on}
            onChange={(e) => {
              setEndsOn(e.target.value);
            }}
          />
          <small className="hint">{T.fixed.endsHint}</small>
        </div>
      )}
    </LedgerSheet>
  );
}
