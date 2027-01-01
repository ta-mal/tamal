import { useCallback, useEffect, useRef, useState } from 'react';
import type { PinSession, PosStaff } from '@tamal/api-client';
import type { PickerRefreshResult } from '../device/pickerRefresh';
import type { Paired, Tablet } from '../device/tablet';
import { fromBase64 } from '../lib/bytes';
import { startStamping, stampOf } from '../local/serverClock';
import { hiddenForNoPin } from '../local/staffToday';
import { assertCheckable, checkPin, UnsupportedVerifierError } from '../pin/pinCrypto';
import { newPinSession } from '../pin/pinSession';
import { nextWaitMs, NO_TRIES, readClock, triesLeft, waitLeft, type Tries } from '../pin/throttle';
import { clock, ROLE_ES, S } from '../strings';
import { Shell, Spinner } from '../ui/Shell';
import { afterReset as afterResetStep } from './afterReset';
import { forgotPinLine, nextWaitLine } from './forgotPin';
import { PinPad } from './PinPad';
import { refreshedText } from './refreshedText';
import { type ResetClosed, ResetPin } from './ResetPin';

interface Props {
  paired: Paired;
  verifierKeyB64: string;
  staff: PosStaff[] | null;
  tablet: Tablet;
  online: boolean;
  notice: string | null;
  /** D27: the person an idle lock sent away; their name is already picked, only the PIN is left. */
  returning?: string | null;
  /** "Soy otra persona": the person who was away is not the one at the tablet. */
  onSomebodyElse?: () => void;
  onEnter: (person: PosStaff, session: PinSession) => void;
  /**
   * #1764: asks for the staff list (`device/pickerRefresh.ts`): `false` when the picker shows
   * (at most every 15 s), `true` for "¿No apareces? Actualizar". The answer arrives through
   * `staff`.
   */
  onRefresh?: ((force: boolean) => Promise<PickerRefreshResult>) | undefined;
}

/** The link's state: idle, asking, or the one line after an answer. */
type Asked = 'idle' | 'asking' | 'ok' | 'failed';

const ignore = () => undefined;

/** "Who are you", then that person's PIN, checked on the tablet with no network. */
export function LockScreen({
  paired,
  verifierKeyB64,
  staff,
  tablet,
  online,
  notice,
  returning = null,
  onSomebodyElse,
  onEnter,
  onRefresh,
}: Props) {
  const people = (staff ?? []).filter((p) => p.is_active && p.pin !== null);
  const [chosen, setWho] = useState<PosStaff | null>(null);
  // #1764: the person as the list has them now, so a PIN the manager just changed is the one
  // checked, not the one the list had when the name was tapped; one who left the list has no pad.
  const who = chosen === null ? null : (people.find((p) => p.id === chosen.id) ?? null);
  const [typed, setTyped] = useState(0);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [shake, setShake] = useState(false);
  const [tries, setTries] = useState<Tries>(NO_TRIES);
  const [now, setNow] = useState(readClock());
  const digits = useRef<number[]>([]);
  const pad = useRef<HTMLElement>(null);
  const [asked, setAsked] = useState<Asked>('idle');
  const mounted = useRef(false);
  // #1990: "Pide a un gerente" is open (for the person locked out), and what it said when done.
  const [asking, setAsking] = useState<{ locked: string | null } | null>(null);
  const [resetNote, setResetNote] = useState<string | null>(null);
  const [pickAfterReset, setPickAfterReset] = useState<string | null>(null);

  // #1764: the picker asks for the staff list each time it shows, and each time the tablet
  // comes back to the front on it; the list the tablet holds shows meanwhile.
  useEffect(() => {
    mounted.current = true;
    if (onRefresh !== undefined) void onRefresh(false);
    const back = () => {
      if (document.visibilityState === 'visible') void onRefresh?.(false);
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', back);
    };
  }, [onRefresh]);
  async function askNow() {
    if (onRefresh === undefined || asked === 'asking') return;
    setAsked('asking');
    const got = await onRefresh(true);
    if (mounted.current) setAsked(got === 'failed' ? 'failed' : 'ok');
  }

  // #1764: a person given up leaves the list while picked: their PIN pad goes with them.
  // #1768: any time the list has no pad for them (a list that is not there too), never only when a
  // list says so, so the pad cannot come back later with the old digits.
  const pickedGone = chosen !== null && who === null;
  useEffect(() => {
    if (!pickedGone) return;
    digits.current = [];
    setTyped(0);
    setWho(null);
  }, [pickedGone]);

  // #1768: a manager gave the picked person a PIN of another length while they typed: the digits
  // typed are for the old one, so they start again. Keyed on the length, never the verifier
  // object (every new list gives each person a new one).
  const pinLength = who?.pin?.digits ?? null;
  useEffect(() => {
    digits.current = [];
    setTyped(0);
  }, [pinLength]);

  // One column or a zoomed screen: bring the pad into view when a person is picked.
  useEffect(() => {
    if (who !== null) pad.current?.scrollIntoView({ block: 'nearest' });
  }, [who]);

  const wait = waitLeft(tries, now);
  const forgot = forgotPinLine(tries, wait);
  useEffect(() => {
    if (wait === 0) return;
    const t = window.setInterval(() => {
      setNow(readClock());
    }, 500);
    return () => {
      window.clearInterval(t);
    };
  }, [wait]);

  async function choose(person: PosStaff, keepNote = false) {
    digits.current = [];
    setTyped(0);
    setMessage(null);
    if (!keepNote) setResetNote(null);
    const at = readClock();
    const t = await tablet.readTries(person.id, at);
    setTries(t);
    setNow(at);
    setWho(person);
  }

  // The person an idle lock sent away is picked for them (D27): one PIN, no name to tap first.
  const preselected = useRef(false);
  useEffect(() => {
    if (returning === null || preselected.current) return;
    const back = people.find((p) => p.id === returning);
    if (back === undefined) return;
    preselected.current = true;
    void choose(back);
    // `choose` is stable in effect: it only reads the tablet and sets state (once, guarded above).
  }, [returning, people]);
  const resuming = returning !== null && who?.id === returning;

  // #1990: after a new PIN, the person is picked again once the tablet's list has their new PIN.
  useEffect(() => {
    if (pickAfterReset === null) return;
    const back = people.find((p) => p.id === pickAfterReset);
    setPickAfterReset(null);
    if (back !== undefined) void choose(back, true);
    // `choose` is stable in effect, as above.
  }, [pickAfterReset, people]);
  async function afterReset(personId: string, name: string) {
    setAsking(null);
    setResetNote(S.lock.resetDone(name));
    setWho(null); // no pad with the old PIN while the list is asked for
    const got = onRefresh === undefined ? 'failed' : await onRefresh(true);
    if (!mounted.current) return;
    // A list that did not arrive still holds the old PIN: no pad for it, and the screen says so.
    const next = afterResetStep(got, personId, name);
    setResetNote(next.note);
    if (next.pick !== null) setPickAfterReset(next.pick);
  }
  function resetClosed(why: ResetClosed) {
    setAsking(null);
    if (why === 'idle') setResetNote(S.lock.resetIdle);
  }

  const check = useCallback(
    async (person: PosStaff, entered: number[]) => {
      const verifier = person.pin;
      if (verifier === null) return;
      setChecking(true);
      try {
        // The try is counted as wrong before the PIN is tested, under a lock every tab shares,
        // so tabs typing together cannot test more PINs than the count allows; a right PIN
        // clears the count. While the stored count says to wait, no PIN is tested at all.
        assertCheckable(verifier); // a PIN this tablet cannot check never costs a try
        const at = readClock();
        const turn = await tablet.startTry(person.id, at);
        if (turn.blocked) {
          setTries(turn.tries);
          setNow(at);
          setMessage(null);
          return;
        }
        const keys = await checkPin(entered, verifier, fromBase64(verifierKeyB64));
        if (keys === null) {
          setTries(turn.tries);
          setNow(at);
          setShake(true);
          setMessage(waitLeft(turn.tries, at) > 0 ? null : S.lock.wrong(triesLeft(turn.tries)));
          return;
        }
        try {
          await tablet.clearTries(person.id);
          setTries(NO_TRIES);
        } catch (error) {
          keys.proofKey.fill(0);
          throw error;
        }
        // TM-2153: from this PIN on, everything this person saves is dated on the server's clock
        // as the tablet knows it now, so a tablet with the wrong hour still sells on today.
        startStamping();
        onEnter(person, await newPinSession(keys, person.id, paired.deviceId, stampOf(at.wall)));
      } catch (error) {
        if (error instanceof UnsupportedVerifierError) setMessage(S.lock.cantCheck);
        else throw error;
      } finally {
        entered.fill(0);
        digits.current = [];
        setTyped(0);
        setChecking(false);
      }
    },
    [onEnter, paired.deviceId, tablet, verifierKeyB64],
  );

  const onDigit = useCallback(
    (d: number) => {
      if (who?.pin == null || checking || waitLeft(tries, readClock()) > 0) return;
      if (digits.current.length >= who.pin.digits) return;
      digits.current.push(d);
      setTyped(digits.current.length);
      setShake(false);
      if (digits.current.length === who.pin.digits) void check(who, digits.current);
    },
    [who, checking, tries, check],
  );
  const onErase = useCallback(() => {
    digits.current.pop();
    setTyped(digits.current.length);
  }, []);

  const context = { strong: paired.location.name, rest: paired.name };
  if (asking !== null) {
    return (
      <Shell context={context}>
        <ResetPin
          locationId={paired.location.id}
          lockedId={asking.locked}
          tablet={tablet}
          onDone={(id, name) => void afterReset(id, name)}
          onClose={resetClosed}
        />
      </Shell>
    );
  }

  return (
    <Shell context={context}>
      <div className="lock" data-picked={who !== null}>
        <section className="lock-people" aria-labelledby="who-title">
          <div className="lock-head">
            <h1 id="who-title" className="title">
              {S.lock.who}
            </h1>
            {!online && <span className="chip chip-warn">{S.lock.offline}</span>}
          </div>
          {resetNote !== null && (
            <p className="notice notice-ok" role="status">
              {resetNote}
            </p>
          )}
          {resetNote === null && notice !== null && (who === null || resuming) && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          {staff === null ? (
            <p className="progress">
              <Spinner /> {S.pairing.downloading}
            </p>
          ) : people.length === 0 ? (
            <p className="notice">{S.lock.nobody}</p>
          ) : (
            <ul className="people" role="list">
              {people.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="person"
                    aria-pressed={who?.id === p.id}
                    disabled={checking}
                    onClick={() => void choose(p)}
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
          {staff !== null && onRefresh !== undefined && (
            <div className="lock-refresh">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={asked === 'asking' || checking}
                onClick={() => void askNow()}
              >
                {asked === 'asking' ? S.lock.refreshing : S.lock.refresh}
              </button>
              <p className="hint" role="status">
                {asked === 'ok'
                  ? refreshedText(hiddenForNoPin(staff))
                  : asked === 'failed'
                    ? S.lock.refreshFailed
                    : ''}
              </p>
            </div>
          )}
        </section>
        {who?.pin != null ? (
          <section ref={pad} className="lock-pad card" aria-labelledby="pin-title">
            <h2 id="pin-title" className="pin-title">
              {wait > 0
                ? S.lock.waitTitle
                : resuming
                  ? S.lock.resume(who.display_name)
                  : S.lock.hello(who.display_name)}
            </h2>
            <PinPad
              length={who.pin.digits}
              typed={typed}
              disabled={checking || wait > 0}
              shake={shake}
              message={
                checking
                  ? S.lock.checking
                  : (message ?? (wait === 0 ? nextWaitLine(nextWaitMs(tries)) : null))
              }
              wait={wait > 0 ? { caption: S.lock.wait(who.display_name), time: clock(wait) } : null}
              onDigit={onDigit}
              onErase={onErase}
            />
            {forgot !== null && (
              <>
                <p className="hint lock-forgot" role="status">
                  {forgot}
                </p>
                <button
                  type="button"
                  className="btn btn-outline"
                  disabled={checking}
                  onClick={() => {
                    setAsking({ locked: who.id });
                  }}
                >
                  {S.lock.askManager}
                </button>
              </>
            )}
            <button
              type="button"
              className="btn btn-ghost"
              disabled={checking}
              onClick={() => {
                if (resuming) onSomebodyElse?.();
                setWho(null);
              }}
            >
              {resuming ? S.lock.somebodyElse : S.lock.other}
            </button>
          </section>
        ) : (
          people.length > 0 && (
            <section className="lock-pad lock-pad-resting card" aria-hidden="true">
              <p className="pin-title">{S.lock.pick}</p>
              <PinPad
                length={4}
                typed={0}
                disabled
                shake={false}
                message={null}
                wait={null}
                onDigit={ignore}
                onErase={ignore}
              />
            </section>
          )
        )}
      </div>
    </Shell>
  );
}
