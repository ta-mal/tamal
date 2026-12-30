import { useRef, useState, type ReactNode } from 'react';
import { isApiError, type LocationRef } from '@tamal/api-client';
import { connectionStatus } from '../../../../connectivity/connectivity';
import { useConnectivity } from '../../../../connectivity/store';
import { ConfirmArchive } from '../../../admin/kit';
import { SlidePanel } from '../../../../ui/SlidePanel';
import '../../../pos/floor.css';
import '../../../pos/orderSheet.css';
import './expenses.css';
import './fixedCosts.css';
import { isVersionConflict } from './fixedCosts';
import { LEDGER_ES as T } from './ledgerStrings';

export type SaveFailure =
  { kind: 'conflict'; message?: string } | { kind: 'other'; message: string };

/** What the sheet says when a save fails: a 401 is the caller's; a stale version has its own text. */
export function failureOf(error: unknown): SaveFailure {
  if (isVersionConflict(error)) return { kind: 'conflict' };
  return {
    kind: 'other',
    message: isApiError(error) && !error.unreachable ? error.messageEs : T.common.failed,
  };
}

/** It may be stored: nothing came back, or a proxy answered for the server. */
const noAnswer = (error: unknown) =>
  !isApiError(error) || error.unreachable || error.code === 'bad_response' || error.status >= 500;

/** Answers that say the write is not stored; others (too many requests) say nothing of a first try. */
const NOT_STORED = ['validation_error', 'conflict', 'not_found', 'version_conflict'];

type Write = 'save' | 'delete';

/**
 * One write at a time. One with no answer may be stored, so the form locks and only the same
 * write goes again (`again`), until the server says what it has.
 */
export function useLedgerWrite(onExpired: () => void) {
  const [busy, setBusy] = useState<Write | null>(null);
  const [unanswered, setUnanswered] = useState<Write | null>(null);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  /** The list on the page may be old: closing reads it again. */
  const stale = useRef(false);
  const run = async (what: Write, call: (again: boolean) => Promise<void>) => {
    const again = unanswered !== null;
    setBusy(what);
    setFailure(null);
    try {
      await call(again);
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      else if (noAnswer(error)) {
        stale.current = true;
        setUnanswered(what);
        setFailure({
          kind: 'other',
          message: what === 'save' ? T.common.unknown : T.payroll.deleteUnknown,
        });
      } else {
        if (isApiError(error) && NOT_STORED.includes(error.code)) {
          setUnanswered(null);
          if (error.code !== 'validation_error') stale.current = true;
        }
        const failed = failureOf(error);
        setFailure(
          failed.kind === 'conflict' && again ? { ...failed, message: T.changed } : failed,
        );
      }
      setBusy(null);
    }
  };
  return { busy, unanswered, failure, stale, run };
}

/**
 * The panel the forms share: the form, one Guardar (disabled while offline), and the failure.
 * A version conflict shows "Recargar" and never overwrites silently.
 */
export function LedgerSheet({
  title,
  dirty,
  ready,
  saving,
  unanswered = null,
  failure,
  onSave,
  onClose,
  onReload,
  remove,
  children,
}: {
  title: string;
  /** Something is typed and not saved. */
  dirty: boolean;
  ready: boolean;
  saving: boolean;
  /** This write may be stored: only the same one can be sent again. */
  unanswered?: Write | null;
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
  const busy = saving || remove?.busy === true;
  return (
    <SlidePanel
      title={title}
      onClose={onClose}
      dirty={dirty}
      busy={busy}
      footer={
        <button
          type="button"
          className="btn btn-primary btn-block"
          disabled={busy || offline || !ready || conflict || unanswered === 'delete'}
          onClick={onSave}
        >
          {saving
            ? T.common.saving
            : offline
              ? T.common.offline
              : unanswered === 'save'
                ? T.common.retry
                : T.common.save}
        </button>
      }
    >
      <div className="pos-item-form expense-form">
        <fieldset className="ledger-fields" disabled={busy || unanswered !== null}>
          {children}
        </fieldset>
        {failure !== null && (
          <div className="stack">
            <p className="notice notice-error" role="alert">
              {failure.message ?? T.conflict}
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
              disabled={busy || offline || conflict || unanswered === 'save'}
              onClick={() => {
                setAsking(true);
              }}
            >
              {remove.label}
            </button>
          ))}
      </div>
    </SlidePanel>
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
