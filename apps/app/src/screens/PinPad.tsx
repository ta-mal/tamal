import { useEffect } from 'react';
import { S } from '../strings';

interface Props {
  length: number;
  typed: number;
  disabled: boolean;
  shake: boolean;
  onDigit: (d: number) => void;
  onErase: () => void;
}

const KEYS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

/** Ten glazed tiles and the dots. A hardware keyboard works too. Digits are never shown. */
export function PinPad({ length, typed, disabled, shake, onDigit, onErase }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (disabled || e.metaKey || e.ctrlKey || e.altKey) return;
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
    <div className="pinpad">
      <div
        className={shake ? 'pin-dots shake' : 'pin-dots'}
        role="img"
        aria-label={`${typed} de ${length} dígitos`}
      >
        {Array.from({ length }, (_, i) => (
          <i key={i} className={i < typed ? 'on' : undefined} />
        ))}
      </div>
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
