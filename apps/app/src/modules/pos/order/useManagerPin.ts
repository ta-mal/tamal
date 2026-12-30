import type { PosStaff } from '@tamal/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Asked, AskedAny, Authority } from '../../../pin/authority';
import type { PinKeys } from '../../../pin/pinCrypto';
import { readClock } from '../../../pin/throttle';
import { nextWaitLine } from '../../../screens/forgotPin';
import { S } from '../../../strings';
import { messageOf } from '../useOrderActions';

/**
 * A manager's PIN typed on the pad to allow one thing (#168, #727): who, the digits, the wrong
 * tries and the wait that carries over from the lock screen. A right PIN calls `onKeys` with the
 * manager and the proof key for the one proof the caller makes; the digits are zeroed right
 * after and never shown or kept. `formReady`: the rest of the form is filled in; with a manager picked the pad is `ready`.
 */
export function useManagerPin(
  authority: Authority,
  managers: readonly PosStaff[],
  formReady: boolean,
  onKeys: (manager: PosStaff, keys: PinKeys) => Promise<void>,
  /** #1216: nobody is picked; the PIN alone says who (`approverMode` is `pin`). */
  byPin = false,
) {
  const [manager, setManager] = useState<PosStaff | null>(
    managers.length === 1 ? (managers[0] ?? null) : null,
  );
  const [typed, setTyped] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [shake, setShake] = useState(false);
  const [waitUntil, setWaitUntil] = useState(0);
  // #2190: what one more wrong PIN would cost; said once the lock has ended.
  const [nextMs, setNextMs] = useState(0);
  const [now, setNow] = useState(Date.now());
  const digits = useRef<number[]>([]);
  // Who is picked now: an answer about the person picked before is dropped (#2190).
  const pickedNow = useRef<PosStaff | null>(manager);
  const waitMs = Math.max(0, waitUntil - now);
  const anyone = byPin && manager === null;
  const ready = formReady && (manager !== null || anyone);
  const padSize = manager?.pin?.digits ?? managers[0]?.pin?.digits ?? 4;
  // One reading of the clock for both: two reads a millisecond apart would show a wait of 1 ms
  // (the countdown, the pad disabled) until the next tick, when nobody is waiting (#761).
  const startWait = useCallback((at: number, ms: number) => {
    setNow(at);
    setWaitUntil(at + ms);
  }, []);

  useEffect(() => {
    if (waitMs === 0) return;
    const t = window.setInterval(() => {
      setNow(Date.now());
    }, 500);
    return () => {
      window.clearInterval(t);
    };
  }, [waitMs]);

  // On a phone the pad is the last thing in a column that scrolls: once the form is filled and
  // a manager picked, bring it into view so the keys are under the thumb (#1212).
  const wasReady = useRef(ready);
  useEffect(() => {
    // Only when it turns ready, not when the sheet opens ready (one manager): the questions stay
    // where they are. (A ref set every run, so StrictMode's second run reads the same.)
    const before = wasReady.current;
    wasReady.current = ready;
    if (!ready || before) return;
    const frame = window.requestAnimationFrame(() => {
      // Not while a field is being typed in (a discount's amount turns the form valid).
      if (document.activeElement?.matches('input, textarea') === true) return;
      const pads = document.querySelectorAll('dialog[open] .pos-void-pad');
      const pad = pads[pads.length - 1];
      if (pad === undefined) return;
      const box = pad.getBoundingClientRect();
      const view = pad.closest('.pos-sheet-body')?.getBoundingClientRect();
      const top = Math.max(0, view?.top ?? 0);
      const bottom = Math.min(window.innerHeight, view?.bottom ?? window.innerHeight);
      if (box.top >= top && box.bottom <= bottom) return;
      pad.scrollIntoView({ block: 'end' });
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [ready]);

  // A person's wait carries over from the lock screen: read it when they are picked.
  useEffect(() => {
    digits.current = [];
    setTyped(0);
    setMessage(null);
    setNextMs(0);
    pickedNow.current = manager;
    if (manager === null && !anyone) return;
    let stopped = false;
    void (manager === null ? authority.waitOfAny() : authority.waitOf(manager)).then((left) => {
      if (stopped) return;
      startWait(Date.now(), left);
    });
    void (manager === null ? authority.nextWaitOfAny() : authority.nextWaitOf(manager)).then(
      (next) => {
        if (!stopped) setNextMs(next);
      },
    );
    return () => {
      stopped = true;
    };
  }, [manager, anyone, authority, startWait]);

  const submit = useCallback(
    async (entered: number[]) => {
      if (manager === null && !anyone) return;
      setBusy(true);
      const refreshNext = async () => {
        const next = await (manager === null
          ? authority.nextWaitOfAny()
          : authority.nextWaitOf(manager));
        if (pickedNow.current === manager) setNextMs(next);
      };
      try {
        const asked: Asked | AskedAny =
          manager === null
            ? await authority.askAny(managers, entered)
            : await authority.ask(manager, entered);
        const who: PosStaff | null =
          manager ??
          (asked.kind === 'ok' ? (asked as Extract<AskedAny, { kind: 'ok' }>).person : null);
        if (asked.kind === 'cantCheck') {
          setMessage(S.lock.cantCheck);
        } else if (asked.kind === 'blocked') {
          startWait(readClock().wall, asked.waitMs);
          setMessage(null);
          await refreshNext();
        } else if (asked.kind === 'wrong') {
          setShake(true);
          startWait(Date.now(), asked.waitMs);
          setMessage(asked.waitMs > 0 ? null : S.lock.wrong(asked.triesLeft));
          await refreshNext();
        } else if (who === null) {
          asked.keys.proofKey.fill(0);
        } else {
          try {
            await onKeys(who, asked.keys);
          } catch (error) {
            setMessage(messageOf(error));
          } finally {
            // A proof key is for one proof: whatever the form did with it, it ends here.
            asked.keys.proofKey.fill(0);
          }
        }
      } catch (error) {
        // The tablet could not count or save the try: said, never a silent sheet.
        setMessage(messageOf(error));
      } finally {
        digits.current = [];
        setTyped(0);
        setBusy(false);
      }
    },
    [authority, manager, managers, anyone, onKeys, startWait],
  );

  const onDigit = useCallback(
    (d: number) => {
      if (!ready || busy || waitMs > 0) return;
      const size = padSize;
      if (digits.current.length >= size) return;
      digits.current.push(d);
      setTyped(digits.current.length);
      setShake(false);
      if (digits.current.length === size) void submit(digits.current);
    },
    [ready, busy, waitMs, padSize, submit],
  );
  const onErase = useCallback(() => {
    // While the PIN is being checked the digits are not touched: that would cost a wrong try.
    if (busy) return;
    digits.current.pop();
    setTyped(digits.current.length);
  }, [busy]);

  // #1278: a name is said only when the person at the screen picked it. With one manager the
  // tablet picked for them, and the prompt would hand a waiter someone else's name.
  const pickedName = managers.length > 1 && !byPin ? (manager?.display_name ?? '') : '';

  return {
    manager,
    pickedName,
    setManager,
    ready,
    padSize,
    typed,
    busy,
    // #2190: once a lock has ended and nothing else is said, what one more wrong PIN costs.
    message: message ?? (waitMs === 0 ? nextWaitLine(nextMs) : null),
    shake,
    waitMs,
    onDigit,
    onErase,
  };
}
