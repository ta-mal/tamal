import { useEffect, useRef } from 'react';
import { EXPENSES_ES as T } from './expensesStrings';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '0'] as const;

/**
 * The money keypad: twelve big keys. Digits shift in from the right (`pushDigits`); a hardware
 * keyboard works too, except while a text field has the focus, the form is locked (a disabled
 * fieldset only stops the buttons) or another panel is open on top.
 */
export function Keypad({
  onDigits,
  onErase,
}: {
  onDigits: (digits: string) => void;
  onErase: () => void;
}) {
  const pad = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (pad.current?.closest('fieldset:disabled')) return;
      const top = [...document.querySelectorAll('dialog[open]')].at(-1);
      if (top !== undefined && !top.contains(pad.current)) return;
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
      ) {
        return;
      }
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        onDigits(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        onErase();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [onDigits, onErase]);
  return (
    <div ref={pad} className="expense-keypad" role="group" aria-label={T.sheet.keypad}>
      {KEYS.map((k) => (
        <button
          key={k}
          type="button"
          className="expense-key"
          onClick={() => {
            onDigits(k);
          }}
        >
          {k}
        </button>
      ))}
      <button type="button" className="expense-key" aria-label={T.sheet.erase} onClick={onErase}>
        <span aria-hidden="true">⌫</span>
      </button>
    </div>
  );
}
