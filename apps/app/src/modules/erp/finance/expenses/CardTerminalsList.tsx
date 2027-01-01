import { useCallback, useId, useState } from 'react';
import {
  isApiError,
  newIdempotencyKey,
  roleHasPermission,
  type CardTerminal,
} from '@tamal/api-client';
import { toast } from 'sonner';
import { useShowBranch } from '../../../../shell/branch';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { useServerData } from '../../../admin/kit';
import { useBusinessDate } from '../businessDay';
import {
  byBranch,
  parseFee,
  terminalCreateBody,
  terminalUpdateBody,
  terminalWhen,
} from './cardTerminals';
import { failureOf, LedgerSheet, PlaceSelect, type SaveFailure } from './LedgerSheet';
import { LEDGER_ES as T } from './ledgerStrings';
import './fixedCosts.css';

/**
 * Finanzas › Gastos y nómina › Terminales (#1400): each branch's card terminals, the ended ones
 * too; add, edit and stop using for `settings.manage`, as the general card fee.
 */
export function CardTerminals({ admin }: { admin: AdminContextValue }) {
  const { api, onExpired, locations } = admin;
  // the list is of every branch
  useShowBranch(null);
  const today = useBusinessDate();
  const canWrite = roleHasPermission(admin.role, 'settings.manage');
  const [editing, setEditing] = useState<CardTerminal | 'new' | null>(null);
  const fetchIt = useCallback(
    () => api.listAll('listCardTerminals', { query: { include_inactive: true, limit: 200 } }),
    [api],
  );
  const { data, failed, reload, change } = useServerData(
    fetchIt,
    today,
    onExpired,
    T.terminals.error,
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
      + {T.terminals.add}
    </button>
  );

  return (
    <div className="expenses">
      <div className="expenses-head">
        <h3 className="expenses-title">{T.terminals.title}</h3>
        {data !== null && data.length > 0 && addButton}
      </div>
      <p className="hint">{T.terminals.what}</p>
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
          {T.terminals.loading}
        </p>
      ) : data.length === 0 ? (
        <div className="ledger-empty">
          <p className="hint">{T.terminals.empty}</p>
          {addButton}
        </div>
      ) : (
        <ul className="expenses-list ledger-list" aria-label={T.terminals.list}>
          {byBranch(data, placeName, today).map((t) => (
            <li key={t.id} className="ledger-row">
              <button
                type="button"
                className="ledger-row-main"
                disabled={!canWrite}
                onClick={() => {
                  setEditing(t);
                }}
              >
                <span className="expenses-what">
                  <span>{t.name}</span>
                  <small>
                    {[placeName(t.location_id), ...terminalWhen(t, today)]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
                <span className="expenses-amount">{t.fee_pct}% + IVA</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {editing !== null && data !== null && (
        <TerminalSheet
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
          onSaved={(made) => {
            change((d) =>
              d.some((t) => t.id === made.id)
                ? d.map((t) => (t.id === made.id ? made : t))
                : [...d, made],
            );
            setEditing(null);
            toast.success(T.terminals.saved);
          }}
        />
      )}
    </div>
  );
}

function TerminalSheet({
  admin,
  today,
  row,
  onClose,
  onReload,
  onSaved,
}: {
  admin: AdminContextValue;
  today: string;
  row: CardTerminal | null;
  onClose: () => void;
  onReload: () => void;
  onSaved: (made: CardTerminal) => void;
}) {
  const { api, onExpired, locations } = admin;
  const ids = useId();
  const [name, setName] = useState(row?.name ?? '');
  const [fee, setFee] = useState<string>(row?.fee_pct ?? '');
  const [firstPlace] = useState(
    row?.location_id ?? (locations.length === 1 ? (locations[0]?.id ?? '') : ''),
  );
  const [place, setPlace] = useState(firstPlace);
  const [firstFrom] = useState(row?.starts_on ?? today);
  const [from, setFrom] = useState(firstFrom);
  const [endsOn, setEndsOn] = useState(row?.ends_on ?? '');
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [key] = useState(newIdempotencyKey);
  const badFee = fee.trim() !== '' && parseFee(fee) === null;
  const ready =
    name.trim() !== '' &&
    parseFee(fee) !== null &&
    place !== '' &&
    from !== '' &&
    (endsOn === '' || endsOn >= from);

  const save = async () => {
    setSaving(true);
    setFailure(null);
    const form = { name, fee, from, endsOn };
    try {
      onSaved(
        row === null
          ? await api.call('createCardTerminal', {
              body: terminalCreateBody(form, place),
              idempotencyKey: key,
            })
          : await api.call('updateCardTerminal', {
              path: { id: row.id },
              body: terminalUpdateBody(row, form),
            }),
      );
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      else setFailure(failureOf(error));
      setSaving(false);
    }
  };

  return (
    <LedgerSheet
      title={row === null ? T.terminals.add : T.terminals.edit}
      dirty={
        name !== (row?.name ?? '') ||
        fee !== (row?.fee_pct ?? '') ||
        place !== firstPlace ||
        from !== firstFrom ||
        endsOn !== (row?.ends_on ?? '')
      }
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
        <label htmlFor={`${ids}-name`}>{T.terminals.name}</label>
        <input
          id={`${ids}-name`}
          type="text"
          maxLength={120}
          placeholder={T.terminals.namePlaceholder}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
      </div>
      <div className="field">
        <label htmlFor={`${ids}-fee`}>{T.terminals.fee}</label>
        <input
          id={`${ids}-fee`}
          type="text"
          inputMode="decimal"
          value={fee}
          aria-invalid={badFee}
          aria-describedby={`${ids}-fee-hint`}
          onChange={(e) => {
            setFee(e.target.value);
          }}
        />
        <small id={`${ids}-fee-hint`} className={badFee ? 'field-error' : 'hint'}>
          {badFee ? T.terminals.badFee : T.terminals.feeHint}
        </small>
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
        <label htmlFor={`${ids}-from`}>{T.terminals.from}</label>
        <input
          id={`${ids}-from`}
          type="date"
          value={from}
          onChange={(e) => {
            setFrom(e.target.value);
          }}
        />
      </div>
      {row !== null && (
        <div className="field">
          <label htmlFor={`${ids}-ends`}>{T.terminals.endsOn}</label>
          <input
            id={`${ids}-ends`}
            type="date"
            value={endsOn}
            min={from}
            onChange={(e) => {
              setEndsOn(e.target.value);
            }}
          />
          <small className="hint">{T.terminals.endsHint}</small>
        </div>
      )}
    </LedgerSheet>
  );
}
