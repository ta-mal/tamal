import { useId, useRef } from 'react';
import { formatCentavos, S } from '../../../strings';
import { DOLLARS, formatUsd } from '../../../stringsDollars';
import { type DollarDraft, parseUsd, usdBills } from './dollars';

interface Props {
  /** Today's rate, pesos per dollar ("17.25"). */
  rate: string;
  /** What is charged now (amount plus tip), in centavos: the bills cover it. */
  charged: number;
  usdText: string;
  draft: DollarDraft;
  busy: boolean;
  onType: (text: string) => void;
  /** A bill tapped: it takes the payment in the same tap. */
  onBill: (cents: number) => void;
}

/**
 * TM-2105 (proposed, recommended default "dolares"; design 08 section 6.1): Cobrar's "Dólares".
 * The rate of the day, the US bills that cover what is due (smallest first, at most three; each
 * tap takes the payment), then Otro, which opens "Paga en dólares con" (cents allowed). The pad
 * says "US$20.00 = $345.00 al tipo de cambio 17.25" as it is typed; the change is in pesos.
 * Dollars worth less than what is due pay that much; the rest stays "Falta cobrar".
 */
export function DollarPay({ rate, charged, usdText, draft, busy, onType, onBill }: Props) {
  const fieldId = useId();
  const field = useRef<HTMLInputElement>(null);
  const typed = parseUsd(usdText);
  return (
    <div className="pos-group pos-pay-row pos-pay-cash" data-testid="pay-dollars">
      <p className="pos-paid-note" data-testid="usd-rate">
        {DOLLARS.todayRate(rate)}
      </p>
      <div className="pos-quick pos-quick-cash" role="group" aria-label={DOLLARS.method}>
        {usdBills(charged, rate).map((cents) => (
          <button
            key={cents}
            type="button"
            className="pos-chip"
            aria-disabled={busy}
            onClick={() => {
              onBill(cents);
            }}
          >
            {formatUsd(cents).replace('.00', '')}
          </button>
        ))}
        <button
          type="button"
          className="pos-chip"
          onClick={() => {
            field.current?.focus();
            field.current?.select();
          }}
        >
          {DOLLARS.other}
        </button>
      </div>
      <label className="pos-label" htmlFor={fieldId}>
        <span>{DOLLARS.paysWith}</span>
      </label>
      <span className="pos-money">
        <span aria-hidden="true">US$</span>
        <input
          id={fieldId}
          ref={field}
          className="pos-input"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={usdText}
          onChange={(event) => {
            onType(event.target.value);
          }}
        />
      </span>
      <p className="pos-change" role="status" data-testid="usd-preview">
        {draft.ok && typed !== null ? (
          <>
            <span data-testid="usd-worth">
              {DOLLARS.worth(formatUsd(typed), formatCentavos(draft.worth), rate)}
            </span>{' '}
            {draft.partial
              ? DOLLARS.partial(formatCentavos(draft.worth))
              : draft.change !== null && draft.change > 0
                ? `· ${S.pos.pay.change} ${formatCentavos(draft.change)}`
                : `· ${S.pos.pay.noChange}`}
          </>
        ) : null}
      </p>
    </div>
  );
}
