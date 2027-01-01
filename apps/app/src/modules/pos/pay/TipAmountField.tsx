import { useEffect, useRef } from 'react';
import { S } from '../../../strings';

const T = S.pos.pay;

/** Puts the cursor in a field and selects what it holds, so the keyboard comes up in one tap. */
export function focusAndSelect(field: { focus(): void; select(): void } | null): void {
  field?.focus();
  field?.select();
}

/**
 * The amount typed after the tip chip "Otra" (#2213). It is shown only while "Otra" is chosen, so
 * it takes the focus as it appears, as "Otro monto" does for the amount.
 */
export function TipAmountField({
  value,
  onChange,
}: {
  value: string;
  onChange: (text: string) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    focusAndSelect(field.current);
  }, []);
  return (
    <span className="pos-money">
      <span aria-hidden="true">$</span>
      <input
        ref={field}
        className="pos-input"
        type="text"
        inputMode="decimal"
        autoComplete="off"
        aria-label={T.tipAmount}
        placeholder={T.tipPlaceholder}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </span>
  );
}
