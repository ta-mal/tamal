import { useShowBranch } from '../../../../shell/branch';
import { useCallback, useId, useState } from 'react';
import { isApiError, newIdempotencyKey, type PayrollEntry } from '@tamal/api-client';
import { formatCentavos } from '../../../../strings';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { useServerData } from '../../../admin/kit';
import { useBusinessDate } from '../businessDay';
import { AmountField } from './AmountField';
import { canRecordExpense } from './expenses';
import { failureOf, LedgerSheet, PlaceSelect, type SaveFailure } from './LedgerSheet';
import { LEDGER_ES as T } from './ledgerStrings';
import {
  addDays,
  deleteQuestion,
  groupByPeriod,
  lastWeek,
  payrollCreateBody,
  payrollUpdateBody,
  periodLabel,
  periodOk,
} from './payroll';
import './fixedCosts.css';
import { toast } from 'sonner';

/** Days back the list reaches. */
const HISTORY_DAYS = 120;
/** Days ahead, so a period that has not started yet stays listed. */
const AHEAD_DAYS = 31;

/** Finanzas › Gastos y nómina › Nómina (#1117): one amount per period and branch, grouped by period. */
export function Payroll({ admin }: { admin: AdminContextValue }) {
  const { api, onExpired, locations } = admin;
  // the list is of every branch
  useShowBranch(null);
  const today = useBusinessDate();
  const canWrite = canRecordExpense(admin.role);
  const [editing, setEditing] = useState<PayrollEntry | 'new' | null>(null);

  const fetchIt = useCallback(
    () =>
      api.listAll('listPayrollEntries', {
        query: {
          start: addDays(today, -HISTORY_DAYS),
          end: addDays(today, AHEAD_DAYS),
          limit: 200,
        },
      }),
    [api, today],
  );
  const { data, failed, reload, change } = useServerData(
    fetchIt,
    today,
    onExpired,
    T.payroll.error,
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
      + {T.payroll.add}
    </button>
  );

  return (
    <div className="expenses">
      <div className="expenses-head">
        <h3 className="expenses-title">{T.payroll.title}</h3>
        {data !== null && data.length > 0 && addButton}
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
          {T.payroll.loading}
        </p>
      ) : data.length === 0 ? (
        <div className="ledger-empty">
          <p className="hint">{T.payroll.empty}</p>
          {addButton}
        </div>
      ) : (
        <div className="ledger-groups" role="list" aria-label={T.payroll.list}>
          {groupByPeriod(data).map((g) => (
            <section key={g.key} role="listitem" className="ledger-group">
              <h4 className="ledger-group-title">{periodLabel(g.start, g.end)}</h4>
              <ul className="expenses-list ledger-list">
                {g.rows.map((p) => (
                  <li key={p.id} className="ledger-row">
                    <button
                      type="button"
                      className="ledger-row-main"
                      disabled={!canWrite}
                      onClick={() => {
                        setEditing(p);
                      }}
                    >
                      <span className="expenses-what">
                        <span>{placeName(p.location_id)}</span>
                      </span>
                      <span className="expenses-amount">{formatCentavos(p.amount)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {editing !== null && (
        <PayrollSheet
          admin={admin}
          today={today}
          row={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
          onReload={() => {
            setEditing(null);
            reload();
          }}
          onSaved={(made, replaced) => {
            change((d) => (replaced ? d.map((p) => (p.id === made.id ? made : p)) : [made, ...d]));
            setEditing(null);
            toast.success(T.payroll.saved);
          }}
          onDeleted={(gone) => {
            change((d) => d.filter((p) => p.id !== gone.id));
            setEditing(null);
            toast.success(T.payroll.deleted);
          }}
        />
      )}
    </div>
  );
}

export function PayrollSheet({
  admin,
  today,
  row,
  prefill,
  onClose,
  onReload,
  onSaved,
  onDeleted,
}: {
  admin: AdminContextValue;
  today: string;
  row: PayrollEntry | null;
  /** A new entry that starts with these (El mes: tapping a "Falta"). */
  prefill?: { place: string; start: string; end: string };
  onClose: () => void;
  onReload: () => void;
  onSaved: (made: PayrollEntry, replaced: boolean) => void;
  /** The entry was archived. Only an existing entry has it. */
  onDeleted?: (gone: PayrollEntry) => void;
}) {
  const { api, onExpired, locations } = admin;
  const ids = useId();
  const week = lastWeek(today);
  const [cents, setCents] = useState(row?.amount ?? 0);
  const [place, setPlace] = useState(
    row?.location_id ?? prefill?.place ?? (locations.length === 1 ? (locations[0]?.id ?? '') : ''),
  );
  const [start, setStart] = useState(row?.period_start ?? prefill?.start ?? week.start);
  const [end, setEnd] = useState(row?.period_end ?? prefill?.end ?? week.end);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [key] = useState(newIdempotencyKey);
  const badPeriod = start !== '' && end !== '' && !periodOk(start, end);
  const ready = cents > 0 && place !== '' && periodOk(start, end);

  const save = async () => {
    setSaving(true);
    setFailure(null);
    try {
      if (row === null) {
        const made = await api.call('createPayrollEntry', {
          body: payrollCreateBody({ cents, place, start, end }),
          idempotencyKey: key,
        });
        onSaved(made, false);
      } else {
        const made = await api.call('updatePayrollEntry', {
          path: { id: row.id },
          body: payrollUpdateBody(row, { cents, start, end }),
        });
        onSaved(made, true);
      }
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      else setFailure(failureOf(error));
      setSaving(false);
    }
  };

  const remove = async (gone: PayrollEntry) => {
    setDeleting(true);
    setFailure(null);
    try {
      await api.call('archivePayrollEntry', { path: { id: gone.id } });
      onDeleted?.(gone);
    } catch (error) {
      // already gone elsewhere: the same outcome the user asked for
      if (isApiError(error) && error.status === 404) onDeleted?.(gone);
      else if (isApiError(error) && error.status === 401) onExpired();
      else if (isApiError(error) && !error.unreachable)
        setFailure({ kind: 'other', message: error.messageEs });
      else setFailure({ kind: 'other', message: T.payroll.deleteFailed });
      setDeleting(false);
    }
  };

  return (
    <LedgerSheet
      title={row === null ? T.payroll.add : T.payroll.edit}
      ready={ready}
      saving={saving}
      failure={failure}
      onSave={() => {
        void save();
      }}
      onClose={onClose}
      onReload={onReload}
      remove={
        row !== null && onDeleted !== undefined
          ? {
              label: T.payroll.remove,
              question: deleteQuestion(
                locations.find((l) => l.id === row.location_id)?.name ?? '',
                row.period_start,
                row.period_end,
              ),
              body: T.payroll.removeBody,
              busy: deleting,
              onYes: () => {
                void remove(row);
              },
            }
          : undefined
      }
    >
      <AmountField cents={cents} hint={T.payroll.amountHint} onChange={setCents} />
      {(locations.length > 1 || row !== null) && (
        <PlaceSelect
          id={`${ids}-place`}
          locations={locations}
          value={place}
          disabled={row !== null}
          onChange={setPlace}
        />
      )}
      <div className="ledger-dates">
        <div className="field">
          <label htmlFor={`${ids}-start`}>{T.payroll.start}</label>
          <input
            id={`${ids}-start`}
            type="date"
            value={start}
            onChange={(e) => {
              setStart(e.target.value);
            }}
          />
        </div>
        <div className="field">
          <label htmlFor={`${ids}-end`}>{T.payroll.end}</label>
          <input
            id={`${ids}-end`}
            type="date"
            value={end}
            onChange={(e) => {
              setEnd(e.target.value);
            }}
          />
        </div>
      </div>
      {badPeriod && (
        <p className="notice notice-error" role="alert">
          {T.payroll.badPeriod}
        </p>
      )}
    </LedgerSheet>
  );
}
