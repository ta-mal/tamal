import { isApiError, type Staff } from '@tamal/api-client';
import { type RefObject, type SyntheticEvent, useEffect, useMemo, useRef, useState } from 'react';
import { makeApi } from '../api';
import type { Tablet } from '../device/tablet';
import { type Account, revokeSession } from '../manager/account';
import { clearPersonTries } from '../pin/authority';
import { SignIn } from '../manager/SignIn';
import { ROLE_ES, S } from '../strings';
import { Spinner } from '../ui/Shell';
import { IDLE_CHECK_MS, IdleWatch } from './resetIdle';
import {
  ManagerHold,
  RESET_IDLE_MS,
  resetFailure,
  resettable,
  resetPinProblem,
} from './resetPinRules';

const T = S.admin.staff;

/** Why the flow closed with no new PIN: Cancelar, or nobody touched the tablet. */
export type ResetClosed = 'cancel' | 'idle';

interface Props {
  /** The tablet's own location: only its people are listed. */
  locationId: string;
  /** The person who was typing a wrong PIN, listed (and picked) first. */
  lockedId: string | null;
  tablet: Tablet;
  /** The PIN is saved, this tablet's wrong-PIN count for the person is gone, the session ended. */
  onDone: (personId: string, name: string) => void;
  onClose: (why: ResetClosed) => void;
}

type Step =
  | { k: 'signIn'; notice: string | null }
  | { k: 'loading' }
  | { k: 'failed' }
  | { k: 'pick'; people: Staff[] };

/**
 * #1990 "pin-cuenta" (proposed, recommended default, waiter loop r97): "Pide a un gerente" on the
 * lock screen. The manager signs in with their own account (`manager/SignIn.tsx`), picks a person
 * of this location the account may change, and types the new PIN twice (`PUT
 * /v1/staff/{id}/pin`). The session lives in memory only (`ManagerHold`) and ends on save,
 * Cancelar, leaving, and after two minutes with no touch; nothing of it is written to storage.
 * The PIN inputs are uncontrolled, as in the staff screen: the PIN never sits in React state or
 * the page's HTML, and they are cleared after every answer.
 */
export function ResetPin({ locationId, lockedId, tablet, onDone, onClose }: Props) {
  const hold = useRef<ManagerHold | null>(null);
  const [step, setStep] = useState<Step>({ k: 'signIn', notice: null });
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pinRef = useRef<HTMLInputElement>(null);
  const againRef = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const api = useMemo(() => makeApi({ user: () => hold.current?.token() ?? null }), []);

  // One session holder per showing; leaving (for any reason) closes it.
  useEffect(() => {
    alive.current = true;
    const h = new ManagerHold(revokeSession);
    hold.current = h;
    return () => {
      alive.current = false;
      void h.close();
    };
  }, []);

  // Two minutes with no touch: the session ends and the lock screen is back. On the clock, checked
  // often and when the tablet wakes (`IdleWatch`); a page put away (closed, back-forward) ends it.
  useEffect(() => {
    const watch = new IdleWatch(RESET_IDLE_MS, Date.now, () => {
      void hold.current?.close();
      closeRef.current('idle');
    });
    const timer = window.setInterval(() => {
      watch.check();
    }, IDLE_CHECK_MS);
    const touch = () => {
      watch.touch();
    };
    const shown = () => {
      if (document.visibilityState === 'visible') watch.check();
    };
    // The page put away (closed, or kept by the back-forward cache) ends the session and the flow,
    // so a page brought back shows the lock screen, never a sign-in that can no longer hold.
    const away = () => {
      void hold.current?.close();
      closeRef.current('cancel');
    };
    const events = ['pointerdown', 'keydown', 'input'] as const;
    for (const e of events) document.addEventListener(e, touch, true);
    document.addEventListener('visibilitychange', shown);
    window.addEventListener('pagehide', away);
    return () => {
      window.clearInterval(timer);
      for (const e of events) document.removeEventListener(e, touch, true);
      document.removeEventListener('visibilitychange', shown);
      window.removeEventListener('pagehide', away);
    };
  }, []);

  const pickedPerson = step.k === 'pick' ? step.people.find((p) => p.id === picked) : undefined;
  useEffect(() => {
    if (pickedPerson !== undefined) pinRef.current?.focus();
  }, [pickedPerson]);

  const clearPins = () => {
    if (pinRef.current !== null) pinRef.current.value = '';
    if (againRef.current !== null) againRef.current.value = '';
  };

  /** Back to the sign-in: this session is over (or may not do this). */
  function signInAgain(notice: string) {
    void hold.current?.end();
    clearPins();
    setPicked(null);
    setError(null);
    setStep({ k: 'signIn', notice });
  }

  async function load() {
    setStep({ k: 'loading' });
    try {
      const all = await api.listAll('listStaff');
      if (!alive.current) return;
      const people = resettable(all, locationId, lockedId);
      setPicked((now) =>
        people.some((p) => p.id === now) ? now : people[0]?.id === lockedId ? lockedId : null,
      );
      setStep({ k: 'pick', people });
    } catch (err) {
      if (!alive.current) return;
      if (isApiError(err) && err.status === 401) signInAgain(S.lock.resetSignedOut);
      else if (isApiError(err) && err.status === 403) signInAgain(S.lock.resetNotAllowed);
      else setStep({ k: 'failed' });
    }
  }

  function signedIn(account: Account) {
    if (hold.current?.hold(account) !== true) return;
    setError(null);
    void load();
  }

  function cancel() {
    clearPins();
    void hold.current?.close();
    onClose('cancel');
  }

  async function save(e: SyntheticEvent, person: Staff) {
    e.preventDefault();
    if (busy) return;
    const pin = pinRef.current?.value ?? '';
    const wrong = resetPinProblem(pin, againRef.current?.value ?? '');
    setError(wrong);
    if (wrong !== null) return;
    setBusy(true);
    try {
      await api.call('setStaffPin', { path: { id: person.id }, body: { pin } });
    } catch (err) {
      if (!alive.current) return;
      const failed = resetFailure(err);
      if (failed.kind === 'signedOut') {
        signInAgain(S.lock.resetSignedOut);
        return;
      }
      if (failed.kind !== 'offline') clearPins();
      setError(failed.text);
      if (failed.kind === 'stale') void load();
      return;
    } finally {
      if (alive.current) setBusy(false);
    }
    clearPins();
    try {
      await clearPersonTries(tablet, person.id);
    } catch {
      // The PIN is saved either way; a count this tablet could not clear ends with its wait.
    }
    await hold.current?.close();
    if (alive.current) onDone(person.id, person.display_name);
  }

  const cancelButton = (
    <button type="button" className="btn btn-ghost" disabled={busy} onClick={cancel}>
      {S.admin.common.cancel}
    </button>
  );

  if (step.k !== 'pick') {
    return (
      <div className="reset reset-narrow stack">
        <p className="reset-lead">{S.lock.resetLead}</p>
        {step.k === 'signIn' && step.notice !== null && (
          <p className="notice" role="status">
            {step.notice}
          </p>
        )}
        {step.k === 'signIn' && <SignIn onSignedIn={signedIn} shared />}
        {step.k === 'loading' && (
          <p className="progress">
            <Spinner /> {T.loading}
          </p>
        )}
        {step.k === 'failed' && (
          <>
            <p className="notice notice-error" role="alert">
              {T.loadError}
            </p>
            <button type="button" className="btn btn-outline btn-pos" onClick={() => void load()}>
              {S.admin.common.retry}
            </button>
          </>
        )}
        {cancelButton}
      </div>
    );
  }

  return (
    <div className="lock reset" data-picked={pickedPerson !== undefined}>
      <section className="lock-people" aria-labelledby="reset-who">
        <h1 id="reset-who" className="title">
          {S.lock.resetWho}
        </h1>
        {step.people.length === 0 ? (
          <p className="notice">{S.lock.resetNobody}</p>
        ) : (
          <ul className="people" role="list">
            {step.people.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="person"
                  aria-pressed={p.id === picked}
                  disabled={busy}
                  onClick={() => {
                    clearPins();
                    setError(null);
                    setPicked(p.id);
                  }}
                >
                  <span className="person-initial" aria-hidden="true">
                    {p.display_name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="person-name">{p.display_name}</span>
                  <span className="person-role">{ROLE_ES[p.role]}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="lock-pad card" aria-labelledby="reset-pin-title">
        {pickedPerson === undefined ? (
          <>
            <p id="reset-pin-title" className="pin-title">
              {S.lock.resetPick}
            </p>
            {error !== null && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}
          </>
        ) : (
          <form className="stack" noValidate onSubmit={(e) => void save(e, pickedPerson)}>
            <h2 id="reset-pin-title" className="pin-title">
              {T.pinTitle(pickedPerson.display_name)}
            </h2>
            <PinInput id="reset-p" label={T.pinNew} inputRef={pinRef} error={error} />
            <PinInput id="reset-p2" label={T.pinAgain} inputRef={againRef} error={error} />
            <p id="reset-ph" className="hint">
              {T.pinHint}
            </p>
            {error !== null && (
              <p id="reset-pe" className="field-error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="btn btn-primary btn-pos" disabled={busy}>
              {busy && <Spinner />}
              {T.savePin}
            </button>
          </form>
        )}
        {cancelButton}
      </section>
    </div>
  );
}

/**
 * One PIN input, never shown: `type="password"` with `autocomplete="one-time-code"`, as the staff
 * screen's (`off` is ignored on password fields), so the tablet's browser neither fills in nor
 * offers to save it; uncontrolled, so the PIN never reaches the page's HTML.
 */
function PinInput({
  id,
  label,
  inputRef,
  error,
}: {
  id: string;
  label: string;
  inputRef: RefObject<HTMLInputElement | null>;
  error: string | null;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        ref={inputRef}
        className="reset-pin"
        type="password"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        spellCheck={false}
        data-1p-ignore
        data-lpignore="true"
        aria-invalid={error !== null}
        aria-describedby={error === null ? 'reset-ph' : 'reset-ph reset-pe'}
      />
    </div>
  );
}
