import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { isApiError, type LocationRef } from '@tamal/api-client';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';

/** The small pieces the admin screens share: running a write, asking before archiving, rows. */

export interface Note {
  text: string;
  tone: 'ok' | 'error';
}

/** A write's words when it fails: the server's own plain Spanish, else ours. */
export function failureText(error: unknown): string {
  if (isApiError(error) && error.status === 404) return S.admin.common.gone;
  return isApiError(error) && !error.unreachable ? error.messageEs : S.admin.common.saveError;
}

/**
 * Runs one write at a time. `run` gives back null when it worked (or the sign-in ended: the
 * manager's side is already leaving), else the words to show. A write that failed because the
 * row changed or is gone, or that was one of several, reloads the list so the screen shows what
 * the server has.
 */
export function useRunner(onExpired: () => void, reload: () => void) {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const run = useCallback(
    async (call: () => Promise<void>, options: { reload?: boolean } = {}) => {
      setBusy(true);
      try {
        await call();
        return null;
      } catch (error) {
        if (!alive.current) return null;
        if (isApiError(error) && error.status === 401) {
          onExpired();
          return null;
        }
        const stale =
          isApiError(error) && (error.status === 404 || error.code === 'version_conflict');
        if (options.reload === true || stale) reload();
        return failureText(error);
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [onExpired, reload],
  );
  return { busy, run };
}

/**
 * After a form or a question closes, focus goes back to the button that opened it (or to
 * `fallback` when that row is gone). `open` is what is open now: null when nothing is.
 */
export function useFocusReturn(
  open: string | null,
  fallback: RefObject<HTMLElement | null>,
): (buttonId: string) => void {
  const back = useRef<string | null>(null);
  useEffect(() => {
    if (open !== null) return;
    const id = back.current;
    back.current = null;
    if (id === null) return;
    const target = document.getElementById(id) ?? fallback.current;
    target?.focus();
  }, [open, fallback]);
  return (buttonId) => {
    back.current = buttonId;
  };
}

/** Said after a write, and read out by screen readers. */
export function Notes({ note }: { note: Note | null }) {
  return (
    <div aria-live="polite">
      {note !== null && note.tone === 'ok' && <p className="notice notice-ok">{note.text}</p>}
      {note !== null && note.tone === 'error' && (
        <p className="notice notice-error" role="alert">
          {note.text}
        </p>
      )}
    </div>
  );
}

export function LocationPicker({
  locations,
  value,
  onChange,
}: {
  locations: readonly LocationRef[];
  value: string;
  onChange: (id: string) => void;
}) {
  const id = useId();
  if (locations.length < 2) return null;
  return (
    <div className="field admin-place">
      <label htmlFor={id}>{S.admin.common.place}</label>
      <select
        id={id}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      >
        {locations.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/** "¿Archivar …?": opens on Cancelar, so a stray Enter never archives. Escape closes it. */
export function ConfirmArchive({
  title,
  body,
  busy,
  onYes,
  onCancel,
}: {
  title: string;
  body: string;
  busy: boolean;
  onYes: () => void;
  onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    cancel.current?.focus();
  }, []);
  function keys(e: KeyboardEvent) {
    if (e.key === 'Escape' && !busy) onCancel();
  }
  return (
    <div
      className="tablet-confirm stack"
      role="group"
      aria-labelledby={`${id}-t`}
      aria-describedby={`${id}-b`}
      onKeyDown={keys}
    >
      <p id={`${id}-t`} className="tablet-confirm-title">
        {title}
      </p>
      <p id={`${id}-b`} className="tablet-confirm-body">
        {body}
      </p>
      <div className="row">
        <button type="button" className="btn btn-destructive" disabled={busy} onClick={onYes}>
          {busy && <Spinner />}
          {S.admin.common.confirmYes}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          ref={cancel}
          disabled={busy}
          onClick={onCancel}
        >
          {S.admin.common.cancel}
        </button>
      </div>
    </div>
  );
}

/** Up, down, edit and archive for one row. `what` names it for screen readers. */
export function RowActions({
  idKey,
  what,
  canUp,
  canDown,
  disabled,
  onUp,
  onDown,
  onEdit,
  onArchive,
}: {
  /** The row's id: its buttons get `edit-<id>` and `archive-<id>` to return focus to. */
  idKey: string;
  what: string;
  canUp?: boolean;
  canDown?: boolean;
  disabled: boolean;
  onUp?: () => void;
  onDown?: () => void;
  onEdit: () => void;
  onArchive: () => void;
}) {
  const c = S.admin.common;
  return (
    <div className="admin-actions">
      {onUp !== undefined && onDown !== undefined && (
        <>
          <button
            type="button"
            className="btn btn-outline btn-icon"
            aria-label={c.up(what)}
            disabled={disabled || canUp === false}
            onClick={onUp}
          >
            <span aria-hidden="true">↑</span>
          </button>
          <button
            type="button"
            className="btn btn-outline btn-icon"
            aria-label={c.down(what)}
            disabled={disabled || canDown === false}
            onClick={onDown}
          >
            <span aria-hidden="true">↓</span>
          </button>
        </>
      )}
      <button
        type="button"
        id={`edit-${idKey}`}
        className="btn btn-outline"
        aria-label={c.edit(what)}
        disabled={disabled}
        onClick={onEdit}
      >
        {c.editWord}
      </button>
      <button
        type="button"
        id={`archive-${idKey}`}
        className="btn btn-outline"
        aria-label={c.archive(what)}
        disabled={disabled}
        onClick={onArchive}
      >
        {c.archiveWord}
      </button>
    </div>
  );
}

/** A form that closes with Escape. */
export function EscForm({
  onSubmit,
  onCancel,
  className,
  label,
  children,
}: {
  onSubmit: () => void;
  onCancel?: () => void;
  className?: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <form
      className={className}
      aria-label={label}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && onCancel !== undefined) onCancel();
      }}
    >
      {children}
    </form>
  );
}
