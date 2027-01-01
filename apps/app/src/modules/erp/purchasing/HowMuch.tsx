import { Num } from '../inventory/kit';
import { type Bought, boughtBy } from '../inventory/rules';
import type { Typed } from './orders';
import { PURCHASING_ES } from './purchasingStrings';

const A = PURCHASING_ES.a11y;

/** How much of one row, and in what: its measure or one of its packs. */
export function HowMuch({
  name,
  goods,
  value,
  invalid = false,
  onChange,
}: {
  name: string;
  goods: Bought;
  value: Typed;
  invalid?: boolean;
  onChange: (value: Typed) => void;
}) {
  const units = boughtBy(goods);
  return (
    <span className="buy-much">
      <Num
        label={A.cantidad(name, value.unit)}
        value={value.qty}
        invalid={invalid}
        onValue={(qty) => {
          onChange({ ...value, qty });
        }}
      />
      {units.length > 1 ? (
        <select
          className="inv-text"
          aria-label={A.unidad(name)}
          value={value.unit}
          onChange={(e) => {
            onChange({ ...value, unit: e.target.value });
          }}
        >
          {units.map((u) => (
            <option key={u}>{u}</option>
          ))}
        </select>
      ) : (
        <span>{value.unit}</span>
      )}
    </span>
  );
}
