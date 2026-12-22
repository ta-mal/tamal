import { type CSSProperties, useId } from 'react';
import {
  type DayBar,
  isLoss,
  type MissingItem,
  type Period,
  type SalesSplit,
  type Split,
} from './summary';
import { SUMMARY_ES as T } from './summaryStrings';

type Money = (centavos: number) => string;

const WEEKDAY = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const short = (date: string): string => {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return `${SHORT[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? ''} ${d}`;
};
const signed = (money: Money, centavos: number): string =>
  centavos < 0 ? `−${money(-centavos)}` : money(centavos);
const spoken = (date: string): string => {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return `${WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? ''} ${d}`;
};

/** A square's colour by what the sentence is about, as the B sketch: payroll, recipes, the rest. */
const kindOf = (text: string): string =>
  /nómina/i.test(text) ? 'payroll' : /receta/i.test(text) ? 'recipe' : 'other';

/**
 * "Para revisar" (option B): a card of rows with a count; amber only where something is to be
 * recorded ("Capturar ›" opens Gastos y nómina), never loss red. A row with nowhere to go has no
 * arrow.
 */
export function Missing({
  items,
  onOpen,
}: {
  items: readonly MissingItem[];
  /** Opens Finanzas › Gastos y nómina; absent when the person cannot open it. */
  onOpen: ((section: 'expenses') => void) | undefined;
}) {
  const id = useId();
  if (items.length === 0) return null;
  return (
    <section className="finance-missing card card-glass" aria-labelledby={id}>
      <div className="finance-missing-head">
        {/* not a heading: El mes shows this card under its own h3/h4 */}
        <p id={id} className="finance-missing-title">
          {T.missing.title}
        </p>
        <span className="finance-missing-count">
          <span aria-hidden="true">{items.length}</span>
          <span className="sr-only">{T.missing.count(items.length)}</span>
        </span>
      </div>
      <ul>
        {items.map((m, i) => {
          const action = m.to !== null && onOpen !== undefined;
          return (
            <li key={i} className={action ? 'is-action' : undefined}>
              <span className={`finance-missing-dot kind-${kindOf(m.text)}`} aria-hidden="true" />
              <span className="finance-missing-text">{m.text}</span>
              {action && (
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
          );
        })}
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
export function ProfitChart({
  bars,
  money,
  period,
}: {
  bars: readonly DayBar[];
  money: Money;
  period: Period;
}) {
  const id = useId();
  if (bars.length === 0) return null;
  const up = Math.max(0, ...bars.map((b) => b.profit));
  const down = Math.max(0, ...bars.map((b) => -b.profit));
  const span = up + down || 1;
  // the best and the worst day show their value too, not only today
  const best = bars.reduce((x, b) => (b.profit > x.profit ? b : x));
  const worst = bars.reduce((x, b) => (b.profit < x.profit ? b : x));
  const shown = new Set([best.date, worst.date]);
  const title = `${id}-title`;
  // a month's bars are thinner than a value: the values go in one line under the chart instead
  const month = period === 'month';
  const today = bars.find((b) => b.today);
  return (
    <section className="finance-chart card card-glass" aria-labelledby={title}>
      <p id={title} className="finance-block-title">
        {T.chart.title}
      </p>
      <ul className="finance-sr" data-testid="profit-days">
        {bars.map((b) => (
          <li key={b.date}>
            {T.chart.bar(
              spoken(b.date),
              b.profit < 0 ? T.chart.lost(money(-b.profit)) : money(b.profit),
            )}
          </li>
        ))}
      </ul>
      <div
        className={month ? 'finance-bars is-month' : 'finance-bars'}
        aria-hidden="true"
        data-testid="profit-bars"
        style={{ '--up': up / span, '--down': down / span } as CSSProperties}
      >
        {bars.map((b, i) => {
          const amount = b.profit < 0 ? `−${money(-b.profit)}` : money(b.profit);
          // a month's bars are thin: the hover tip names the day too
          const value = month ? `${short(b.date)} · ${amount}` : amount;
          const cls = ['finance-bar', b.today && 'is-today', b.profit < 0 && 'is-neg'];
          if (b.today || shown.has(b.date)) cls.push('is-shown');
          return (
            <div
              key={b.date}
              className={cls.filter(Boolean).join(' ')}
              data-date={b.date}
              data-profit={b.profit}
              style={{ '--i': i, '--h': Math.abs(b.profit) / span } as CSSProperties}
            >
              <span className="finance-bar-value mono">{value}</span>
              <span className="finance-bar-fill" />
              <span className="finance-bar-day">{b.label}</span>
            </div>
          );
        })}
      </div>
      {month && (
        <p className="finance-chart-legend" data-testid="chart-legend">
          <span>
            Mejor: {short(best.date)} · <span className="mono">{signed(money, best.profit)}</span>
          </span>
          <span>
            Peor: {short(worst.date)} ·{' '}
            <span className={worst.profit < 0 ? 'mono is-loss-value' : 'mono'}>
              {signed(money, worst.profit)}
            </span>
          </span>
          {today && (
            <span className="is-today">
              Hoy:{' '}
              <span className={today.profit < 0 ? 'mono is-loss-value' : 'mono'}>
                {signed(money, today.profit)}
              </span>
            </span>
          )}
        </p>
      )}
    </section>
  );
}

const PARTS = [
  ['supplies', T.split.supplies],
  ['payroll', T.split.payroll],
  ['expenses', T.split.expenses],
  ['fees', T.split.fees],
] as const;

/** "De cada $100 que vendiste": a stacked bar and a one-line legend; a loss says "Perdiste $X de cada $100". */
export function Per100({ split }: { split: Split }) {
  const id = useId();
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
      aria-labelledby={id}
    >
      <p id={id} className="finance-block-title">
        {loss ? T.split.lossTitle(-split.profit) : T.split.title}
      </p>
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
          <li
            key={p.k}
            data-part={p.k}
            data-pesos={p.n}
            className={p.k === 'profit' ? 'is-profit-line' : undefined}
          >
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

/** "Cómo se reparten tus ventas": a stacked bar and its legend in % of sales. */
export function SalesShare({ split }: { split: SalesSplit }) {
  const id = useId();
  // On a loss the costs are more than the sales: the bar shows them in proportion to each other.
  const shown = split.parts.filter((p) => p.key !== 'loss' && p.centavos > 0);
  const width = shown.reduce((a, p) => a + p.centavos, 0) || 1;
  return (
    <section
      className={split.loss ? 'finance-split is-loss' : 'finance-split'}
      aria-labelledby={id}
    >
      <p id={id} className="finance-block-title">
        {T.share.title}
      </p>
      <div className="finance-split-bar" aria-hidden="true">
        {shown.map((p) => (
          <span
            key={p.key}
            className={`part-${p.key}`}
            style={{ width: `${(p.centavos / width) * 100}%` }}
          />
        ))}
      </div>
      <ul className="finance-split-legend" data-testid="share">
        {split.parts.map((p) => (
          <li
            key={p.key}
            data-part={p.key}
            className={
              p.key === 'profit' ? 'is-profit-line' : p.key === 'loss' ? 'is-loss-line' : undefined
            }
          >
            <span className={`finance-swatch part-${p.key}`} aria-hidden="true" />
            <span>{T.share[p.key]}</span>
            <span className="mono">{p.pct}%</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
