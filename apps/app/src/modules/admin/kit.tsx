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
  /** A button beside an ok note ("Deshacer"). */
  action?: { label: string; onClick: () => void };
}

/** A write's words when it fails: the server's own plain Spanish, else ours. */
export function failureText(error: unknown, gone: string = S.admin.common.gone): string {
  if (isApiError(error) && error.status === 404) return gone;
  return isApiError(error) && !error.unreachable ? error.messageEs : S.admin.common.saveError;
}

/**
 * Runs one write at a time. `run` gives back null when it worked (or the sign-in ended: the
 * manager's side is already leaving), else the words to show. A write that failed because the
 * row changed or is gone, or that was one of several, reloads the list so the screen shows what
 * the server has.
 */
export function useRunner(onExpired: () => void, reload: () => void, gone?: string) {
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
        // 404: gone. 409: changed meanwhile, in use, or a label taken by a table this screen
        // does not show. Either way the list on screen is out of date.
        const stale = isApiError(error) && (error.status === 404 || error.status === 409);
        if (options.reload === true || stale) reload();
        return failureText(error, gone);
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [onExpired, reload, gone],
  );
  return { busy, run };
}

/**
 * What a screen shows, read from the server: `fetchAll` runs at the start and again on
 * `reload`. A write calls `change` with its answer, so the screen shows what the server last
 * said without asking again. A list that was on its way while a write finished is older than
 * that write: it is dropped and asked for again. `key` restarts the read (a new sign-in).
 */
export function useServerData<T>(
  fetchAll: () => Promise<T>,
  key: unknown,
  onExpired: () => void,
  loadError: string,
) {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const writes = useRef(0);
  const fetchRef = useRef(fetchAll);
  fetchRef.current = fetchAll;
  useEffect(() => {
    const live = { on: true };
    const started = writes.current;
    setFailed(null);
    void (async () => {
      try {
        const next = await fetchRef.current();
        if (!live.on) return;
        if (writes.current !== started) setAttempt((n) => n + 1);
        else setData(next);
      } catch (error) {
        if (!live.on) return;
        if (isApiError(error) && error.status === 401) onExpired();
        else setFailed(isApiError(error) && !error.unreachable ? error.messageEs : loadError);
      }
    })();
    return () => {
      live.on = false;
    };
  }, [attempt, key, onExpired, loadError]);
  const reload = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);
  const change = useCallback((f: (d: T) => T) => {
    writes.current += 1;
    setData((d) => (d === null ? d : f(d)));
  }, []);
  return { data, failed, reload, change };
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

/**
 * The save can move the row whose button opened the panel, and the browser drops the focus: it
 * goes back to that button, or to the screen when the row left the list. `opener`: the id of the
 * button of the open panel, null while none is open.
 */
export function useFocusKept(opener: string | null, fallback: RefObject<HTMLElement | null>): void {
  const was = useRef(opener);
  useEffect(() => {
    const id = was.current;
    was.current = opener;
    if (opener !== null || id === null || document.activeElement !== document.body) return;
    (document.getElementById(id) ?? fallback.current)?.focus();
  }, [opener, fallback]);
}

/** The list could not be read, and the way to try again. */
export function LoadFailed({ failed, onRetry }: { failed: string | null; onRetry: () => void }) {
  if (failed === null) return null;
  return (
    <div className="stack">
      <p className="notice notice-error" role="alert">
        {failed}
      </p>
      <button type="button" className="btn btn-outline" onClick={onRetry}>
        {S.admin.common.retry}
      </button>
    </div>
  );
}

/** Said after a write, and read out by screen readers. */
export function Notes({ note, busy = false }: { note: Note | null; busy?: boolean }) {
  return (
    <div aria-live="polite">
      {note !== null && note.tone === 'ok' && (
        <p className="notice notice-ok">
          {note.text}
          {note.action !== undefined && (
            <>
              {' '}
              <button
                type="button"
                id="note-action"
                className="btn btn-outline"
                disabled={busy}
                onClick={note.action.onClick}
              >
                {note.action.label}
              </button>
            </>
          )}
        </p>
      )}
      {note !== null && note.tone === 'error' && (
        <p className="notice notice-error" role="alert">
          {note.text}
        </p>
      )}
    </div>
  );
}

/** Which location the screen is for. Fixed while a write is on its way. */
export function LocationPicker({
  locations,
  value,
  disabled,
  onChange,
}: {
  locations: readonly LocationRef[];
  value: string;
  disabled: boolean;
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
        disabled={disabled}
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
  locked = false,
  onYes,
  onCancel,
  yes = S.admin.common.confirmYes,
}: {
  title: string;
  body: string;
  busy: boolean;
  /** Something else is being written: not yet. */
  locked?: boolean;
  onYes: () => void;
  onCancel: () => void;
  /** The button that does it. Default: "Sí, archivar". */
  yes?: string;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const id = useId();
  // opens on Cancelar, and back on it when a failed attempt ends (the busy button was disabled)
  useEffect(() => {
    if (!busy) cancel.current?.focus();
  }, [busy]);
  function keys(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    // only the question closes, not the dialog it sits in
    e.preventDefault();
    e.stopPropagation();
    if (!busy) onCancel();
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
        <button
          type="button"
          className="btn btn-destructive"
          disabled={busy || locked}
          onClick={onYes}
        >
          {busy && <Spinner />}
          {yes}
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
  const up = useRef<HTMLButtonElement>(null);
  const down = useRef<HTMLButtonElement>(null);
  const pressed = useRef<'up' | 'down' | null>(null);
  const moveSeen = useRef(false);
  // The arrows stay in the page while a move runs (aria-disabled, not disabled), so a keyboard
  // user can press one again. Moving a row in the page can drop the focus (browsers differ),
  // and at either end the arrow just pressed goes dead: until the move is over, focus goes
  // back to that arrow, or to the other one when this one has nowhere left to go.
  useEffect(() => {
    const side = pressed.current;
    if (side === null) return;
    const now = document.activeElement;
    const lost = now === null || now === document.body || (now as HTMLButtonElement).disabled;
    if (lost) {
      const dead = side === 'up' ? canUp === false : canDown === false;
      const same = side === 'up' ? up : down;
      const other = side === 'up' ? down : up;
      // No scrolling: a long move saves row after row, and the page must stay where it is.
      (dead ? other : same).current?.focus({ preventScroll: true });
    }
    if (disabled) moveSeen.current = true;
    // Over only after a render that showed the move running: a render between the press and the
    // busy state (any other update) must not end the watch before the row has moved.
    if (!disabled && moveSeen.current) {
      moveSeen.current = false;
      // The move is over: the focus calls above never scrolled, so a long move on a small
      // screen may have left the arrow out of view. Bring it back once, only if it is out.
      const held = document.activeElement;
      if (held === up.current || held === down.current) {
        (held as HTMLButtonElement).scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      pressed.current = null;
    }
  });
  return (
    <div className="admin-actions">
      {onUp !== undefined && onDown !== undefined && (
        <>
          <button
            type="button"
            ref={up}
            className="btn btn-outline btn-icon"
            aria-label={c.up(what)}
            aria-disabled={disabled}
            disabled={canUp === false}
            onClick={() => {
              if (disabled) return;
              pressed.current = 'up';
              onUp();
            }}
          >
            <span aria-hidden="true">↑</span>
          </button>
          <button
            type="button"
            ref={down}
            className="btn btn-outline btn-icon"
            aria-label={c.down(what)}
            aria-disabled={disabled}
            disabled={canDown === false}
            onClick={() => {
              if (disabled) return;
              pressed.current = 'down';
              onDown();
            }}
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

/** A form that closes with Escape, except while its save is on its way. */
export function EscForm({
  onSubmit,
  onCancel,
  busy,
  className,
  label,
  children,
}: {
  onSubmit: () => void;
  onCancel?: () => void;
  busy: boolean;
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
        if (e.key === 'Escape' && onCancel !== undefined && !busy) onCancel();
      }}
    >
      {children}
    </form>
  );
}
