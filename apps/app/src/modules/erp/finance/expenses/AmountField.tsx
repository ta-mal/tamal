import { useId, type ReactNode } from 'react';
import { amountText, eraseDigit, pushDigits } from './expenses';
import { Keypad } from './Keypad';
import { LEDGER_ES as T } from './ledgerStrings';

/** The amount shown big, with the shared money keypad under it. Integer centavos, always. */
export function AmountField({
  cents,
  hint,
  onChange,
}: {
  cents: number;
  /** What the amount must include. */
  hint: string;
  onChange: (next: (c: number) => number) => void;
}): ReactNode {
  const id = useId();
  return (
    <>
      <div className="expense-amount">
        <span className="expense-amount-label" id={id}>
          {T.common.amount}
        </span>
        <output
          aria-labelledby={id}
          aria-describedby={`${id}-hint`}
          data-testid="ledger-amount"
          data-centavos={cents}
        >
          {amountText(cents)}
        </output>
      </div>
      <p className="hint" id={`${id}-hint`}>
        {hint}
      </p>
      <Keypad
        onDigits={(d) => {
          onChange((c) => pushDigits(c, d));
        }}
        onErase={() => {
          onChange(eraseDigit);
        }}
      />
    </>
  );
}
