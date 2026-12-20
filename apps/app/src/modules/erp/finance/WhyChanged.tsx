import { useId } from 'react';
import type { StatementLines } from '@tamal/api-client';
import { formatCentavos } from '../../../strings';
import { Per100 } from './SummaryBlocks';
import { type Period, splitOf100 } from './summary';
import { SUMMARY_ES as S } from './summaryStrings';
import { B as T } from './breakdownStrings';
import { biggestExpenseChanges, primeCost, whyChanged } from './whyRules';

/** Whole pesos with the minus the screen uses ("−$85"). */
const pesos = (c: number) => {
  const p = formatCentavos(Math.round(Math.abs(c) / 100) * 100).replace(/\.00$/, '');
  return c < 0 ? `−${p}` : p;
};
const signed = (c: number) => (c > 0 ? `+${pesos(c)}` : pesos(c));
const ARROW = (c: number) => (c > 0 ? '▲' : c < 0 ? '▼' : '■');

/**
 * Finanzas › Desglose, top half (#1234, the "Qué cambió" sketch): what was left, why it changed
 * against the previous period line by line, the prime cost and the expenses that moved most.
 * Every number comes from the two statements the Desglose already reads.
 */
export function WhyChanged({
  now,
  before,
  period,
  was,
}: {
  now: StatementLines;
  before: StatementLines;
  period: Period;
  /** "el mes pasado". */
  was: string;
}) {
  const loss = now.net_profit < 0;
  const split = splitOf100(now);
  const diff = now.net_profit - before.net_profit;
  return (
    <>
      <section
        className={loss ? 'finance-hero finance-why-hero is-loss' : 'finance-hero finance-why-hero'}
        aria-label={loss ? S.heroLoss : S.hero}
      >
        <div className="finance-hero-main">
          <p className="finance-hero-label">
            {loss ? S.heroLoss : S.hero} {S.heroWhen[period]}
          </p>
          <p className="finance-hero-value mono" data-testid="why-profit">
            {pesos(Math.abs(now.net_profit))}
          </p>
          {split !== null && !loss && (
            <p className="finance-why-of100">{T.why.of100(split.profit)}</p>
          )}
          <p className={`finance-hero-change tone-${diff >= 0 ? 'good' : 'watch'}`}>
            <span aria-hidden="true">{ARROW(diff)}</span>{' '}
            {diff === 0 ? T.why.sameAs(was) : T.why.vs(pesos(Math.abs(diff)), diff > 0, was)}
          </p>
        </div>
        {split !== null && <Per100 split={split} />}
      </section>
      <div className="finance-why-grid">
        <WhyCard now={now} before={before} was={was} />
        <div className="finance-why-side">
          <PrimeCard now={now} before={before} />
          <ExpenseMoves now={now} before={before} />
        </div>
      </div>
    </>
  );
}

function WhyCard({
  now,
  before,
  was,
}: {
  now: StatementLines;
  before: StatementLines;
  was: string;
}) {
  const id = useId();
  const why = whyChanged(now, before, was);
  // the longest bar is the biggest move, the profit's own change included
  const widest = Math.max(1, Math.abs(why.total), ...why.rows.map((r) => Math.abs(r.effect)));
  const bar = (effect: number, total?: boolean) => (
    <span className="finance-why-axis" aria-hidden="true">
      <span
        className={`finance-why-bar ${effect >= 0 ? 'is-plus' : 'is-minus'}${total ? ' is-total' : ''}`}
        style={{ width: `${(Math.abs(effect) / widest) * 50}%` }}
      />
    </span>
  );
  return (
    <section className="finance-why card card-glass" aria-labelledby={id}>
      <header className="finance-why-head">
        <h2 id={id} className="finance-block-title">
          {why.title}
        </h2>
        <p className="hint">{T.why.legend}</p>
      </header>
      <ul className="finance-why-rows" data-testid="why">
        {why.rows.map((r) => (
          <li key={r.key} data-line={r.key}>
            <span className="finance-why-text">
              <strong>{r.title}</strong>
              {r.note !== '' && <span className="hint">{r.note}</span>}
            </span>
            {bar(r.effect)}
            <span className={`mono finance-why-amount tone-${r.change.tone}`}>
              {r.change.direction === 'same' ? '$0' : `${r.change.sign}${pesos(r.change.amount)}`}
            </span>
          </li>
        ))}
        <li className="is-total" data-line="net_profit">
          <span className="finance-why-text">
            <strong>{T.why.total}</strong>
          </span>
          {bar(why.total, true)}
          <span className={`mono finance-why-amount tone-${why.total >= 0 ? 'good' : 'watch'}`}>
            {signed(why.total)}
          </span>
        </li>
      </ul>
    </section>
  );
}

function PrimeCard({ now, before }: { now: StatementLines; before: StatementLines }) {
  const id = useId();
  const prime = primeCost(now, before);
  if (prime === null) return null;
  const moved = prime.previous === null ? null : Math.round((prime.pct - prime.previous) * 10) / 10;
  return (
    <section className="finance-prime card card-glass" aria-labelledby={id}>
      <header className="finance-prime-head">
        <h2 id={id} className="finance-block-title">
          {T.prime.title}
        </h2>
        <span className={`finance-prime-band band-${prime.band}`}>{T.prime.band[prime.band]}</span>
      </header>
      <p className="hint">{T.prime.what}</p>
      <p className="finance-prime-value">
        <span className="mono" data-testid="prime">
          {prime.pct.toFixed(1)}%
        </span>{' '}
        <span className="hint">{T.prime.ofSales}</span>
        {moved !== null && prime.previous !== null && (
          <span className={`finance-prime-moved tone-${moved <= 0 ? 'good' : 'watch'}`}>
            {T.prime.moved(moved, prime.previous)}
          </span>
        )}
      </p>
      <div className="finance-prime-scale" aria-hidden="true">
        <span className="band-good" />
        <span className="band-watch" />
        <span className="band-high" />
        <i style={{ left: `${Math.min(prime.pct, 80) * 1.25}%` }} />
      </div>
      <p className="finance-prime-ticks hint" aria-hidden="true">
        <span>0%</span>
        <span>{T.prime.healthy}</span>
        <span>80%</span>
      </p>
    </section>
  );
}

function ExpenseMoves({ now, before }: { now: StatementLines; before: StatementLines }) {
  const id = useId();
  const moves = biggestExpenseChanges(now, before);
  if (moves.length === 0) return null;
  return (
    <section className="finance-moves card card-glass" aria-labelledby={id}>
      <h2 id={id} className="finance-block-title">
        {T.moves.title}
      </h2>
      <ul>
        {moves.map((m) => (
          <li key={m.id}>
            <span
              className={`finance-swatch tone-bg-${m.diff > 0 ? 'watch' : 'good'}`}
              aria-hidden="true"
            />
            <span className="finance-moves-name">{m.name}</span>
            <span className={`mono tone-${m.diff > 0 ? 'watch' : 'good'}`}>{signed(m.diff)}</span>
            <span
              className={`finance-moves-pct is-${m.pct === null ? 'new' : m.diff > 0 ? 'up' : 'down'}`}
            >
              {m.pct === null ? T.moves.new : `${m.pct > 0 ? '+' : '−'}${Math.abs(m.pct)}%`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
