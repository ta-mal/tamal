import type { CSSProperties } from 'react';
import { type DayBar, type MissingItem, type Split, isLoss } from './summary';
import { SUMMARY_ES as T } from './summaryStrings';

type Money = (centavos: number) => string;

const WEEKDAY = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const spoken = (date: string): string => {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return `${WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? ''} ${d}`;
};

/** "Te faltan N cosas": amber, never loss red; each item links to where it is recorded. */
export function Missing({
  items,
  onOpen,
}: {
  items: readonly MissingItem[];
  /** Opens Finanzas › Gastos y nómina; absent when the person cannot open it. */
  onOpen: ((section: 'expenses') => void) | undefined;
}) {
  if (items.length === 0) return null;
  return (
    <section className="finance-missing" aria-label={T.missing.title(items.length)}>
      <p className="finance-missing-title">
        {T.missing.title(items.length)} <span className="finance-review">· {T.missing.review}</span>
      </p>
      <ul>
        {items.map((m) => (
          <li key={m.text}>
            <span>{m.text}</span>
            {m.to !== null && onOpen !== undefined && (
              <button
                type="button"
                className="finance-missing-link"
                aria-label={`${T.missing.open}: ${m.text}`}
                onClick={() => {
                  onOpen('expenses');
                }}
              >
                {T.missing.open} ›
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * One bar per business day, height = that day's net profit; below a zero line when negative (a
 * neutral tone: the loss red is for pesos lost, only in the value text). The values are in each
 * bar's accessible name and show on hover and focus; today's value always shows.
 * shortcut: the bars rise when mounted, not when scrolled into view; upgrade with an observer.
 */
export function ProfitChart({ bars, money }: { bars: readonly DayBar[]; money: Money }) {
  if (bars.length === 0) return null;
  const up = Math.max(0, ...bars.map((b) => b.profit));
  const down = Math.max(0, ...bars.map((b) => -b.profit));
  const span = up + down || 1;
  return (
    <section className="finance-chart card card-glass" aria-label={T.chart.title}>
      <h3 className="finance-block-title">{T.chart.title}</h3>
      <div
        className="finance-bars"
        role="group"
        aria-label={T.chart.label(bars.length)}
        data-testid="profit-bars"
        style={{ '--up': up / span, '--down': down / span } as CSSProperties}
      >
        {bars.map((b, i) => {
          const value = b.profit < 0 ? `−${money(-b.profit)}` : money(b.profit);
          return (
            <div
              key={b.date}
              className={`finance-bar${b.today ? ' is-today' : ''}${b.profit < 0 ? ' is-neg' : ''}`}
              role="img"
              tabIndex={0}
              aria-label={T.chart.bar(
                spoken(b.date),
                b.profit < 0 ? T.chart.lost(money(-b.profit)) : value,
              )}
              data-date={b.date}
              data-profit={b.profit}
              style={{ '--i': i, '--h': Math.abs(b.profit) / span } as CSSProperties}
            >
              <span className="finance-bar-value mono" aria-hidden="true">
                {value}
              </span>
              <span className="finance-bar-fill" aria-hidden="true" />
              <span className="finance-bar-day" aria-hidden="true">
                {b.label}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

const PARTS = [
  ['supplies', T.split.supplies],
  ['payroll', T.split.payroll],
  ['expenses', T.split.expenses],
  ['fees', T.split.fees],
] as const;

/** "De cada $100 que vendes": a stacked bar and its legend; a loss says "Perdiste $X de cada $100". */
export function Per100({ split }: { split: Split }) {
  const loss = isLoss(split.profit);
  // On a loss the costs are more than 100: the bar shows them in proportion to each other.
  const shown: { k: string; label: string; n: number }[] = PARTS.map(([k, label]) => ({
    k,
    label,
    n: split[k],
  }));
  if (!loss) shown.push({ k: 'profit', label: T.split.profit, n: split.profit });
  const width = shown.reduce((a, p) => a + p.n, 0) || 1;
  return (
    <section
      className={loss ? 'finance-split card card-glass is-loss' : 'finance-split card card-glass'}
      aria-label={loss ? T.split.lossTitle(-split.profit) : T.split.title}
    >
      <h3 className="finance-block-title">
        {loss ? T.split.lossTitle(-split.profit) : T.split.title}
      </h3>
      <div className="finance-split-bar" aria-hidden="true">
        {shown
          .filter((p) => p.n > 0)
          .map((p) => (
            <span
              key={p.k}
              className={`part-${p.k}`}
              style={{ width: `${(p.n / width) * 100}%` }}
            />
          ))}
      </div>
      <ul className="finance-split-legend" data-testid="split">
        {shown.map((p) => (
          <li key={p.k} data-part={p.k} data-pesos={p.n}>
            <span className={`finance-swatch part-${p.k}`} aria-hidden="true" />
            <span>{p.label}</span>
            <span className="mono">{T.split.of(p.n)}</span>
          </li>
        ))}
        {loss && (
          <li data-part="profit" data-pesos={split.profit} className="is-loss-line">
            <span className="finance-swatch part-loss" aria-hidden="true" />
            <span>{T.split.loss}</span>
            <span className="mono">{T.split.of(-split.profit)}</span>
          </li>
        )}
      </ul>
    </section>
  );
}
