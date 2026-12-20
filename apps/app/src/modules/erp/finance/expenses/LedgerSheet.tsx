import { useState, type ReactNode } from 'react';
import { isApiError, type LocationRef } from '@tamal/api-client';
import { connectionStatus } from '../../../../connectivity/connectivity';
import { useConnectivity } from '../../../../connectivity/store';
import { ConfirmArchive } from '../../../admin/kit';
import { Sheet } from '../../../pos/floor/FloorSheet';
import '../../../pos/floor.css';
import '../../../pos/orderSheet.css';
import './expenses.css';
import './fixedCosts.css';
import { isVersionConflict } from './fixedCosts';
import { LEDGER_ES as T } from './ledgerStrings';

export type SaveFailure = { kind: 'conflict' } | { kind: 'other'; message: string };

/** What the sheet says when a save fails: a 401 is the caller's; a stale version has its own text. */
export function failureOf(error: unknown): SaveFailure {
  if (isVersionConflict(error)) return { kind: 'conflict' };
  return {
    kind: 'other',
    message: isApiError(error) && !error.unreachable ? error.messageEs : T.common.failed,
  };
}

/**
 * The sheet both forms share: the form, one Guardar (disabled while offline), and the failure.
 * A version conflict shows "Recargar" and never overwrites silently.
 */
export function LedgerSheet({
  title,
  ready,
  saving,
  failure,
  onSave,
  onClose,
  onReload,
  remove,
  children,
}: {
  title: string;
  ready: boolean;
  saving: boolean;
  failure: SaveFailure | null;
  onSave: () => void;
  onClose: () => void;
  onReload: () => void;
  /** "Eliminar" with its confirmation; disabled while offline. Left out: no delete. */
  remove?:
    { label: string; question: string; body: string; busy: boolean; onYes: () => void } | undefined;
  children: ReactNode;
}) {
  const offline = connectionStatus(useConnectivity()) !== 'online';
  const conflict = failure?.kind === 'conflict';
  const [asking, setAsking] = useState(false);
  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <button
          type="button"
          className="btn btn-primary btn-block"
          disabled={saving || offline || !ready || conflict || remove?.busy === true}
          onClick={onSave}
        >
          {saving ? T.common.saving : offline ? T.common.offline : T.common.save}
        </button>
      }
    >
      <div className="pos-item-form expense-form">
        {children}
        {failure !== null && (
          <div className="stack">
            <p className="notice notice-error" role="alert">
              {failure.kind === 'conflict' ? T.conflict : failure.message}
            </p>
            {conflict && (
              <button type="button" className="btn btn-outline" onClick={onReload}>
                {T.reload}
              </button>
            )}
          </div>
        )}
        {remove !== undefined &&
          (asking ? (
            <ConfirmArchive
              title={remove.question}
              body={remove.body}
              busy={remove.busy}
              yes={remove.label}
              onYes={remove.onYes}
              onCancel={() => {
                setAsking(false);
              }}
            />
          ) : (
            <button
              type="button"
              className="btn btn-outline"
              disabled={saving || offline}
              onClick={() => {
                setAsking(true);
              }}
            >
              {remove.label}
            </button>
          ))}
      </div>
    </Sheet>
  );
}

export function PlaceSelect({
  id,
  locations,
  value,
  disabled = false,
  onChange,
}: {
  id: string;
  disabled?: boolean;
  locations: readonly LocationRef[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{T.common.place}</label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      >
        <option value="" disabled>
          {T.common.pickPlace}
        </option>
        {locations.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </select>
    </div>
  );
}
