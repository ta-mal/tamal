import { useCallback, useEffect, useRef, useState } from 'react';
import type { PinSession, PosStaff } from '@tamal/api-client';
import type { Paired, Tablet } from '../device/tablet';
import { fromBase64 } from '../lib/bytes';
import { assertCheckable, checkPin, UnsupportedVerifierError } from '../pin/pinCrypto';
import { newPinSession } from '../pin/pinSession';
import { NO_TRIES, readClock, triesLeft, waitLeft, type Tries } from '../pin/throttle';
import { clock, ROLE_ES, S } from '../strings';
import { Shell, Spinner } from '../ui/Shell';
import { PinPad } from './PinPad';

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
}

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
}: Props) {
  const people = (staff ?? []).filter((p) => p.is_active && p.pin !== null);
  const [who, setWho] = useState<PosStaff | null>(null);
  const [typed, setTyped] = useState(0);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [shake, setShake] = useState(false);
  const [tries, setTries] = useState<Tries>(NO_TRIES);
  const [now, setNow] = useState(readClock());
  const digits = useRef<number[]>([]);
  const pad = useRef<HTMLElement>(null);

  // One column or a zoomed screen: bring the pad into view when a person is picked.
  useEffect(() => {
    if (who !== null) pad.current?.scrollIntoView({ block: 'nearest' });
  }, [who]);

  const wait = waitLeft(tries, now);
  useEffect(() => {
    if (wait === 0) return;
    const t = window.setInterval(() => {
      setNow(readClock());
    }, 500);
    return () => {
      window.clearInterval(t);
    };
  }, [wait]);

  async function choose(person: PosStaff) {
    digits.current = [];
    setTyped(0);
    setMessage(null);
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
        onEnter(person, await newPinSession(keys, person.id, paired.deviceId, at.wall));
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

  return (
    <Shell context={{ strong: paired.location.name, rest: paired.name }}>
      <div className="lock" data-picked={who !== null}>
        <section className="lock-people" aria-labelledby="who-title">
          <div className="lock-head">
            <h1 id="who-title" className="title">
              {S.lock.who}
            </h1>
            {!online && <span className="chip chip-warn">{S.lock.offline}</span>}
          </div>
          {notice !== null && (who === null || resuming) && (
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
              message={checking ? S.lock.checking : message}
              wait={wait > 0 ? { caption: S.lock.wait(who.display_name), time: clock(wait) } : null}
              onDigit={onDigit}
              onErase={onErase}
            />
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
