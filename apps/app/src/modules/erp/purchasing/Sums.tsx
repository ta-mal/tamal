import { pesos } from '../costing/costing';
import { type Part, split } from './purchases';
import { PURCHASING_ES as T } from './purchasingStrings';

/** What was paid, split: into the storeroom, as expenses, left out, IVA. */
export function Sums({
  parts,
  tax,
  total,
}: {
  parts: readonly Part[];
  tax: number;
  total: number;
}) {
  const { goods, spent, categories, out } = split(parts);
  const only = categories.length === 1 ? categories[0] : undefined;
  // a tax withheld makes the total less than its parts
  const rest = total - goods - spent - out - tax;
  const row = (label: string, cents: number, hint?: string) => (
    <div>
      <dt>
        {label} {hint !== undefined && <small>{hint}</small>}
      </dt>
      <dd className="mono">{pesos(cents)}</dd>
    </div>
  );
  return (
    <dl className="inv-sum buy-sum">
      {row(T.alInventario, goods)}
      {spent > 0 &&
        row(only === undefined || only === '' ? T.gasto.varios : T.gasto.de(only), spent)}
      {out > 0 && row(T.noInsumos, out)}
      {tax > 0 && row(T.iva, tax, spent > 0 ? T.gasto.ivaAparte : T.ivaAparte)}
      {rest !== 0 && row(T.ajuste, rest)}
      <div className="is-big">
        <dt>{T.totalPagado}</dt>
        <dd className="mono">{pesos(total)}</dd>
      </div>
    </dl>
  );
}
