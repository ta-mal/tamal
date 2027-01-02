import { useState } from 'react';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import './guestPad.css';

const T = S.pos.orderScreen.guestPad;

/**
 * A digit typed on the pad: as many as `max` has (99 is the top by default), never a leading
 * zero.
 */
export function padType(now: string, key: string, max = 99): string {
  if (!/^[0-9]$/u.test(key) || now.length >= String(max).length) return now;
  if (now === '' && key === '0') return now;
  return now + key;
}

/** The pad's delete key: the last digit goes; an empty pad stays empty. */
export function padDelete(now: string): string {
  return now.slice(0, -1);
}

/** The count the pad holds, 1 to `max` (99 by default), or null while there is none to give OK. */
export function padCount(now: string, max = 99): number | null {
  if (!/^[0-9]+$/u.test(now)) return null;
  const n = Number(now);
  return n >= 1 && n <= max ? n : null;
}

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

/**
 * TM-2287 (proposed, recommended default, waiter loop r157): the "+" chip opens this pad, so a
 * party of 14 is "+", 1, 4, OK (4 taps) and a slip is fixed with the delete key.
 */
export function GuestPad({
  onOk,
  onClose,
  max = 99,
  title = T.title,
}: {
  /** The count typed, 1 to `max`. */
  onOk: (guests: number) => void;
  onClose: () => void;
  /** TM-2344: the quantity pad is this pad with a higher top and its own title. */
  max?: number;
  title?: string;
}) {
  const [typed, setTyped] = useState('');
  const count = padCount(typed, max);
  const key = (digit: string) => (
    <button
      key={digit}
      type="button"
      className="pos-pad-key"
      onClick={() => {
        setTyped((now) => padType(now, digit, max));
      }}
    >
      {digit}
    </button>
  );
  return (
    <Sheet
      onClose={onClose}
      title={title}
      footer={
        <button
          type="button"
          className="btn btn-primary btn-pos pos-submit"
          disabled={count === null}
          onClick={() => {
            if (count !== null) onOk(count);
          }}
        >
          <span>{T.ok}</span>
        </button>
      }
    >
      <div className="pos-pad">
        <output className="pos-pad-screen" aria-live="polite">
          {typed === '' ? '\u00a0' : typed}
        </output>
        <div className="pos-pad-keys" role="group" aria-label={title}>
          {DIGITS.map(key)}
          <span aria-hidden="true" />
          {key('0')}
          <button
            type="button"
            className="pos-pad-key"
            aria-label={T.erase}
            disabled={typed === ''}
            onClick={() => {
              setTyped(padDelete);
            }}
          >
            <span aria-hidden="true">⌫</span>
            <span className="pos-sr">{T.erase}</span>
          </button>
        </div>
      </div>
    </Sheet>
  );
}
