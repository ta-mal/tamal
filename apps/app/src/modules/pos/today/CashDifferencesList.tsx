import { type CashDifferenceRow, cashDifferenceLine } from './cashDifferences';
import { TODAY_ES as T } from './todayStrings';

/** #1998: "Diferencias de caja" on Ventas de hoy; nothing at all when there is none. */
export function CashDifferencesList({ rows }: { rows: readonly CashDifferenceRow[] }) {
  if (rows.length === 0) return null;
  return (
    <section className="today-block" aria-labelledby="today-cash" data-testid="today-cash">
      <h3 id="today-cash">{T.cashTitle}</h3>
      <ul className="today-waiters">
        {rows.map((row) => (
          <li key={row.id} data-testid="today-cash-row">
            <span className="today-name">{cashDifferenceLine(row)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
