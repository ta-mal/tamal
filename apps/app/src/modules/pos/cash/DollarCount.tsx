import { useId } from 'react';
import { DOLLARS, formatUsd } from '../../../stringsDollars';
import { parseUsd } from '../pay/dollars';

/**
 * TM-2105 (proposed, recommended default "dolares"; design 08 section 6.2): the count sheet's
 * "Dólares (US$)" row, a typed total in dollars and cents after the peso bills, and the result's
 * dollars ("Debía haber · Contaste · Diferencia", "Cuadra" / "Falta US$5.00" / "Sobra US$5.00").
 * Like the pesos, no figure of what the drawer should hold shows before the count.
 */

/** The dollars typed: blank is not counted (null), else whole US cents; anything else is a fix. */
export function usdCounted(text: string): { ok: true; cents: number | null } | { ok: false } {
  if (text.trim() === '') return { ok: true, cents: null };
  const cents = parseUsd(text);
  return cents === null ? { ok: false } : { ok: true, cents };
}

export function usdVerdict(difference: number): {
  text: string;
  kind: 'exact' | 'short' | 'over';
} {
  if (difference === 0) return { text: DOLLARS.even, kind: 'exact' };
  const amount = formatUsd(Math.abs(difference));
  return difference < 0
    ? { text: DOLLARS.short(amount), kind: 'short' }
    : { text: DOLLARS.over(amount), kind: 'over' };
}

export function DollarCountRow({
  value,
  onChange,
}: {
  value: string;
  onChange: (text: string) => void;
}) {
  const id = useId();
  const bad = !usdCounted(value).ok;
  return (
    <div className="cash-usd-count" data-testid="count-usd-row">
      <label htmlFor={id} className="cash-label">
        {DOLLARS.countRow}
      </label>
      <div className="pos-money">
        <span aria-hidden="true">US$</span>
        <input
          id={id}
          className="pos-input"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          aria-invalid={bad}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      </div>
      <p className="cash-note">{bad ? DOLLARS.countBad : DOLLARS.countHint}</p>
    </div>
  );
}

export function DollarResult({
  expected,
  counted,
  difference,
}: {
  expected: number;
  counted: number | null;
  difference: number | null;
}) {
  const verdict = difference === null ? null : usdVerdict(difference);
  return (
    <section aria-label={DOLLARS.usdTitle} data-testid="result-usd">
      <h3>{DOLLARS.usdTitle}</h3>
      <dl className="cash-result">
        <div>
          <dt>{DOLLARS.shouldHave}</dt>
          <dd data-testid="result-usd-expected">{formatUsd(expected)}</dd>
        </div>
        <div>
          <dt>{DOLLARS.counted}</dt>
          <dd data-testid="result-usd-counted">
            {counted === null ? DOLLARS.notCounted : formatUsd(counted)}
          </dd>
        </div>
        {verdict !== null && (
          <div className={`cash-diff-${verdict.kind}`}>
            <dt>{DOLLARS.difference}</dt>
            <dd data-testid="result-usd-difference">{verdict.text}</dd>
          </div>
        )}
      </dl>
    </section>
  );
}
