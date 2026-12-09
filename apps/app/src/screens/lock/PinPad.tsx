import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { MAX_PIN_DIGITS, MIN_PIN_DIGITS, pinBytes } from '../../pin/verifier';
import { es } from '../../strings';
import { Icon } from '../../ui/Icon';

/** A PIN half typed and left alone is forgotten after this long. */
const FORGET_AFTER_MS = 20_000;

interface PinPadProps {
  /**
   * The PIN that was typed, as the bytes it is checked from. The pad has already forgotten
   * it; whoever receives it overwrites it when done (`verifyPin` does).
   */
  onSubmit: (pin: Uint8Array<ArrayBuffer>) => void;
  /**
   * The pad enters by itself at this many digits (the person's PIN is known to be that
   * long). Null: "Entrar" does, or the sixth digit.
   */
  autoSubmitAt: number | null;
  /** Nothing can be typed: nobody is chosen, or the person is waiting after wrong PINs. */
  disabled: boolean;
  /** A PIN is being checked. */
  busy: boolean;
  /** The last PIN was wrong: the dots say so with a shape and a shake, not only a colour. */
  error: boolean;
  /** Changes to shake the dots again. */
  shake: number;
  /** The line between the dots and the keys: what to do, or what went wrong. */
  message: ReactNode;
  /** Escape on a keyboard: back to choosing a person. */
  onCancel?: () => void;
}

/**
 * The PIN pad: dots, a line of text and twelve keys.
 *
 * What it does about someone looking over a shoulder, or at the device afterwards:
 * - the screen shows dots, never digits, and nothing on it says which key was pressed last;
 * - the digits are kept in a plain array outside React's state, so they are in no component
 *   tree and no developer tool; they are overwritten the moment they are handed over;
 * - there is no text field, so no keyboard app, no autofill and no password manager sees
 *   them, and nothing is offered to be "remembered";
 * - a screen reader is told how many digits are typed, never which.
 *
 * A hardware keyboard works too: digits, Backspace, Enter, Escape.
 */
export function PinPad({
  onSubmit,
  autoSubmitAt,
  disabled,
  busy,
  error,
  shake,
  message,
  onCancel,
}: PinPadProps) {
  const digits = useRef<number[]>([]);
  const [count, setCount] = useState(0);
  const blocked = disabled || busy;

  const forget = useCallback(() => {
    digits.current.fill(0);
    digits.current.length = 0;
    setCount(0);
  }, []);

  const submit = useCallback(() => {
    if (digits.current.length < MIN_PIN_DIGITS) return;
    const pin = pinBytes(digits.current);
    forget();
    onSubmit(pin);
  }, [forget, onSubmit]);

  const type = useCallback(
    (digit: number) => {
      if (blocked || digits.current.length >= MAX_PIN_DIGITS) return;
      digits.current.push(digit);
      const typed = digits.current.length;
      setCount(typed);
      if (typed === autoSubmitAt || typed === MAX_PIN_DIGITS) submit();
    },
    [autoSubmitAt, blocked, submit],
  );

  const erase = useCallback(() => {
    if (blocked || digits.current.length === 0) return;
    digits.current.pop();
    setCount(digits.current.length);
  }, [blocked]);

  // Nothing half typed survives the pad going away, being hidden or being left alone.
  useEffect(() => {
    const typed = digits.current;
    return () => {
      typed.fill(0);
      typed.length = 0;
    };
  }, []);
  useEffect(() => {
    if (count === 0) return;
    const timer = setTimeout(forget, FORGET_AFTER_MS);
    const onHidden = () => {
      if (document.visibilityState === 'hidden') forget();
    };
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, [count, forget]);

  // A hardware keyboard, wherever the focus is.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (/^[0-9]$/.test(event.key)) {
        if (!event.repeat) type(Number(event.key));
        event.preventDefault();
      } else if (event.key === 'Backspace') {
        erase();
        event.preventDefault();
      } else if (event.key === 'Enter') {
        // Also keeps Enter from pressing whichever key of the pad has the focus.
        event.preventDefault();
        if (!blocked) submit();
      } else if (event.key === 'Escape' && onCancel !== undefined) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
    };
  }, [blocked, erase, onCancel, submit, type]);

  // The places for the digits: as many as the PIN has when that is known, four otherwise,
  // growing if the person types more. Never a hint of a length that is not known.
  const places = autoSubmitAt ?? Math.max(MIN_PIN_DIGITS, count);

  return (
    <div className="pin-pad">
      <div
        // A new key restarts the shake.
        key={shake}
        className={error ? 'pin-dots is-error' : 'pin-dots'}
        aria-hidden="true"
      >
        {Array.from({ length: places }, (_, index) => (
          <i key={index} className={index < count ? 'is-on' : undefined} />
        ))}
      </div>
      <p className="sr-only" role="status">
        {es.lock.digitsTyped(count)}
      </p>

      {message}

      <div className="pin-keys" role="group" aria-label={es.lock.padLabel}>
        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => (
          <button
            key={digit}
            type="button"
            className="pin-key"
            disabled={blocked}
            onClick={() => {
              type(digit);
            }}
          >
            {digit}
          </button>
        ))}
        <button
          type="button"
          className="pin-key pin-key-fn pin-key-enter"
          disabled={blocked || count < MIN_PIN_DIGITS}
          onClick={submit}
        >
          <Icon name="check" />
          {es.lock.enter}
        </button>
        <button
          type="button"
          className="pin-key"
          disabled={blocked}
          onClick={() => {
            type(0);
          }}
        >
          0
        </button>
        <button
          type="button"
          className="pin-key pin-key-fn"
          disabled={blocked || count === 0}
          aria-label={es.lock.eraseLabel}
          onClick={erase}
        >
          {es.lock.erase}
        </button>
      </div>
    </div>
  );
}
