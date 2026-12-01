import type { PosStaff } from '@tamal/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router';
import { useServices } from '../../app/services';
import { q } from '../../local/index';
import { useLocal } from '../../local/react';
import type { PairedDevice } from '../../pairing/pairing';
import { PrintAttentionLocked } from '../../printing/PrintJobs';
import { useSessionState } from '../../session/useSession';
import { ConnectionBanner } from '../../shell/ConnectionBanner';
import { useDocumentTitle } from '../../shell/ScreenHeader';
import { es } from '../../strings';
import { Icon } from '../../ui/Icon';
import { EmptyState, ErrorState, LoadingState } from '../../ui/States';
import { useLanding } from '../landing';
import { PinPad } from './PinPad';
import './lock.css';

/** What the line under the dots says after an attempt. Null: the plain hint. */
type Feedback = { kind: 'wrong'; attemptsLeft: number } | { kind: 'problem'; text: string } | null;

/** "58 s", "4 min 10 s": what is left of a wait, rounded up so it never shows zero early. */
function waitText(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return es.lock.waitSeconds(seconds);
  return es.lock.waitMinutes(Math.floor(seconds / 60), seconds % 60);
}

/**
 * The lock screen of a paired device: who are you, and your PIN (#141).
 *
 * It is what `/entrar` shows once the device holds its location's data. Everything on it
 * comes from the device: the people are the snapshot's, the PIN is checked against the
 * verifier it brought, and none of it waits for a network.
 *
 * A phone shows one step at a time (the people, then the pad, low on the screen where a thumb
 * reaches it). From a tablet up both are side by side, as in the mock.
 */
export function LockScreen({ device }: { device: PairedDevice }) {
  const { auth, session, platform, toasts } = useServices();
  const state = useSessionState();
  const landing = useLanding();
  const staff = useLocal(q.staff());
  const status = useLocal(q.status());

  const [pickedId, setPickedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  /** Said once, at once, to a screen reader. The visible line may keep counting down. */
  const [announcement, setAnnouncement] = useState('');
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);
  const [, setTick] = useState(0);
  const pinSection = useRef<HTMLElement>(null);
  const whoSection = useRef<HTMLElement>(null);
  useDocumentTitle(es.lock.whoTitle);

  // A person who is no longer on the device (deactivated, a sync just said) is not chosen.
  const picked: PosStaff | null =
    staff.data?.find((person) => person.id === pickedId && person.pin != null) ?? null;
  const pinStatus = picked === null ? null : auth.pin.status(picked);
  const waitMs = pinStatus?.waitMs ?? 0;
  const waiting = waitMs > 0;

  // While someone waits, the line counts down.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      setTick((tick) => tick + 1);
    }, 500);
    return () => {
      clearInterval(timer);
    };
  }, [waiting]);

  const pick = useCallback((staffId: string | null) => {
    setPickedId(staffId);
    setFeedback(null);
    setAnnouncement('');
    // The keyboard and a screen reader follow to the step that is now on screen.
    requestAnimationFrame(() => {
      (staffId === null ? whoSection : pinSection).current?.focus({ preventScroll: true });
    });
  }, []);

  const submit = useCallback(
    (pin: Uint8Array<ArrayBuffer>) => {
      if (pickedId === null) {
        pin.fill(0);
        return;
      }
      setBusy(true);
      setFeedback(null);
      void auth.pin
        .signIn(pickedId, pin)
        .then((result) => {
          if (result.ok) {
            platform.haptics.success();
            if (result.failedBefore > 0) {
              toasts.show({ text: es.lock.failedBefore(result.failedBefore), tone: 'error' });
            }
            // Once the session has someone, this screen renders the redirect below.
            session.adopt(result.user);
            return;
          }
          // Wrong, or not allowed: said three ways. The dots shake and change shape, the line
          // says it in words, and a phone gives the "refused" touch.
          platform.haptics.error();
          setShake((count) => count + 1);
          if (result.reason === 'wrong') {
            setFeedback({ kind: 'wrong', attemptsLeft: result.attemptsLeft });
            setAnnouncement(
              result.waitMs > 0
                ? es.lock.waiting(waitText(result.waitMs))
                : es.lock.wrong(result.attemptsLeft),
            );
          } else if (result.reason === 'waiting') {
            setAnnouncement(es.lock.waiting(waitText(result.waitMs)));
          } else {
            const text = es.lock[result.reason];
            setFeedback({ kind: 'problem', text });
            setAnnouncement(text);
          }
        })
        .catch(() => {
          setFeedback({ kind: 'problem', text: es.lock.failed });
          setAnnouncement(es.lock.failed);
        })
        .finally(() => {
          setBusy(false);
        });
    },
    [auth.pin, pickedId, platform.haptics, session, toasts],
  );

  const backToPeople = useCallback(() => {
    pick(null);
  }, [pick]);

  if (state.status === 'signedIn') {
    // Only the person who was here before the lock goes back to the screen they left.
    const keepPlace = auth.pin.lastStaffId() === state.user.id;
    return <Navigate to={landing(state.user.permissions, { keepPlace })} replace />;
  }

  if (staff.error !== null || status.error !== null) {
    return (
      <main className="solo">
        <ErrorState
          level={1}
          retryLabel={es.states.reload}
          onRetry={() => {
            window.location.reload();
          }}
        />
      </main>
    );
  }
  if (staff.data === undefined || status.data === undefined) {
    return (
      <div className="solo">
        <LoadingState />
      </div>
    );
  }

  const people = staff.data;
  const locationName = status.data.location?.name ?? es.appName;

  const message = waiting ? (
    <p className="pin-msg is-error">
      <Icon name="lock" />
      <span className="num">{es.lock.waiting(waitText(waitMs))}</span>
    </p>
  ) : feedback?.kind === 'wrong' ? (
    <p className="pin-msg is-error">
      <Icon name="alert" />
      <span>{es.lock.wrong(feedback.attemptsLeft)}</span>
    </p>
  ) : feedback?.kind === 'problem' ? (
    <p className="pin-msg is-error">
      <Icon name="alert" />
      <span>{feedback.text}</span>
    </p>
  ) : (
    <p className="pin-msg">
      {picked === null
        ? es.lock.choose
        : busy
          ? es.lock.checking
          : pinStatus?.pinLength == null
            ? es.lock.typePinEnter
            : es.lock.typePin}
    </p>
  );

  return (
    <div className="solo-frame">
      <ConnectionBanner />
      {/* #167: a ticket that did not print is said here too, without saying which. */}
      <PrintAttentionLocked />
      <main className={picked === null ? 'lock' : 'lock has-pick'}>
        <header className="lock-head">
          <span className="mark mark-lg" aria-hidden="true">
            t
          </span>
          <h1>{locationName}</h1>
          <p className="muted">{device.name}</p>
        </header>

        {people.length === 0 ? (
          <EmptyState icon="users" title={es.lock.noStaffTitle}>
            {es.lock.noStaffBody}
          </EmptyState>
        ) : (
          <div className="lock-card">
            <section
              className="lock-who"
              ref={whoSection}
              tabIndex={-1}
              aria-labelledby="lock-who-title"
            >
              <h2 id="lock-who-title" className="lock-eyebrow">
                {es.lock.whoTitle}
              </h2>
              <ul className="who-grid" aria-label={es.lock.staffLabel}>
                {people.map((person) => (
                  <li key={person.id}>
                    <button
                      type="button"
                      className="who-card"
                      aria-pressed={picked?.id === person.id}
                      disabled={person.pin == null}
                      onClick={() => {
                        pick(person.id);
                      }}
                    >
                      <span className="avatar" aria-hidden="true">
                        {person.display_name.charAt(0).toUpperCase()}
                      </span>
                      <span className="who-text">
                        <b>{person.display_name}</b>
                        <small>
                          {person.pin == null
                            ? `${es.roles[person.role]} · ${es.lock.noPin}`
                            : es.roles[person.role]}
                        </small>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <section
              className="lock-pin"
              ref={pinSection}
              tabIndex={-1}
              aria-labelledby="lock-pin-title"
            >
              <div className="pin-who">
                <span className={picked === null ? 'avatar is-empty' : 'avatar'} aria-hidden="true">
                  {picked === null ? '?' : picked.display_name.charAt(0).toUpperCase()}
                </span>
                <h2 id="lock-pin-title" className="pin-who-text">
                  <b>{picked === null ? es.lock.pinTitle : picked.display_name}</b>
                  <small>{picked === null ? es.lock.pinEveryone : es.roles[picked.role]}</small>
                </h2>
                {picked !== null && (
                  <button
                    type="button"
                    className="btn btn-quiet pin-change"
                    aria-label={es.lock.changeLabel}
                    onClick={backToPeople}
                  >
                    {es.lock.change}
                  </button>
                )}
              </div>
              <PinPad
                // A new person starts with an empty pad.
                key={picked?.id ?? 'nobody'}
                onSubmit={submit}
                autoSubmitAt={pinStatus?.pinLength ?? null}
                disabled={picked === null || waiting}
                busy={busy}
                error={feedback !== null || waiting}
                shake={shake}
                message={message}
                onCancel={backToPeople}
              />
              <p className="sr-only" role="alert">
                {announcement}
              </p>
            </section>
          </div>
        )}

        {/* No way to the diagnostics from here: on a locked device it is behind a PIN. */}
        <footer className="lock-foot">
          <p className="fine-print">{es.lock.footer(device.name, locationName)}</p>
        </footer>
      </main>
    </div>
  );
}
