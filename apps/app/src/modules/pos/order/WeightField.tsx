import type { DecimalString } from '@tamal/api-client';
import type { Ref } from 'react';
import { S } from '../../../strings';
import { kilosText, parseKilos } from './lines';
import { WEIGHT_CHIPS } from './weightCheck';

interface WeightFieldProps {
  id: string;
  inputRef: Ref<HTMLInputElement>;
  /** What is typed, as text. */
  value: string;
  /** Shown once the person tried to add with a weight that is not one. */
  error: string | null;
  onChange: (typed: string) => void;
}

const asKilos = (typed: string): string | null => {
  const kilos = parseKilos(typed.replace(',', '.'));
  return kilos === null ? null : kilosText(kilos as DecimalString);
};

/**
 * The weight of a dish sold by weight: TM-2102's quick weights (one tap fills the field), then
 * the field itself for anything else (design 08 section 5.2: a weight is typed or chosen).
 */
export function WeightField({ id, inputRef, value, error, onChange }: WeightFieldProps) {
  const chosen = asKilos(value);
  return (
    <div className="pos-group">
      <label className="pos-label" htmlFor={id}>
        <span>{S.pos.item.weight}</span>
      </label>
      <div className="pos-quick" role="group" aria-label={S.pos.item.weightChips}>
        {WEIGHT_CHIPS.map((kilos) => (
          <button
            key={kilos}
            type="button"
            className="pos-chip"
            aria-pressed={chosen === asKilos(kilos)}
            onClick={() => {
              onChange(kilos);
            }}
          >
            {S.pos.item.weightChip(kilos)}
          </button>
        ))}
      </div>
      <input
        id={id}
        ref={inputRef}
        className="pos-input pos-input-number"
        type="text"
        inputMode="decimal"
        value={value}
        placeholder={S.pos.item.weightPlaceholder}
        autoComplete="off"
        maxLength={9}
        aria-invalid={error !== null}
        aria-describedby={error !== null ? `${id}-err` : undefined}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {error !== null && (
        <p className="pos-field-error" id={`${id}-err`} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
