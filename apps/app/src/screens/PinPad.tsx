import { useEffect } from 'react';
import { S } from '../strings';

interface Props {
  length: number;
  typed: number;
  disabled: boolean;
  /** A wrong PIN: the dots shake and turn wine for a moment. */
  shake: boolean;
  /** Under the dots, where the eye already is. */
  message: string | null;
  /** While the person must wait: the countdown takes the place of the dots. */
  wait: { caption: string; time: string } | null;
  onDigit: (d: number) => void;
  onErase: () => void;
}

const KEYS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

/** Ten glazed tiles and the dots. A hardware keyboard works too. Digits are never shown. */
export function PinPad({ length, typed, disabled, shake, message, wait, onDigit, onErase }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (disabled || e.metaKey || e.ctrlKey || e.altKey) return;
      // A field on the same screen (a note) keeps its own keys: digits there are not a PIN.
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      ) {
        return;
      }
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        onDigit(Number(e.key));
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        onErase();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [disabled, onDigit, onErase]);

  return (
    <div className="pinpad" data-waiting={wait !== null}>
      {wait === null ? (
        <div
          className={shake ? 'pin-dots wrong' : 'pin-dots'}
          role="img"
          aria-label={`${typed} de ${length} dígitos`}
        >
          {Array.from({ length }, (_, i) => (
            <i key={i} className={i < typed ? 'on' : undefined} />
          ))}
        </div>
      ) : (
        <p className="pin-wait" role="timer" aria-live="off">
          <span>{wait.caption}</span>
          <strong className="mono">{wait.time}</strong>
        </p>
      )}
      <p className="pin-message" role="alert">
        {message ?? ''}
      </p>
      <div className="pin-keys">
        {KEYS.map((d) => (
          <button
            key={d}
            type="button"
            className="pin-key"
            disabled={disabled}
            onClick={() => {
              onDigit(d);
            }}
          >
            {d}
          </button>
        ))}
        <span />
        <button
          type="button"
          className="pin-key"
          disabled={disabled}
          onClick={() => {
            onDigit(0);
          }}
        >
          0
        </button>
        <button
          type="button"
          className="pin-key pin-key-erase"
          disabled={disabled || typed === 0}
          onClick={onErase}
        >
          {S.lock.erase}
        </button>
      </div>
    </div>
  );
}
