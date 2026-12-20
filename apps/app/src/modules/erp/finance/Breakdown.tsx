import { Fragment, useCallback, useState } from 'react';
import { type IncomeStatement } from '@tamal/api-client';
import { formatCentavos } from '../../../strings';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import { type DetailRow, headers, type Row, statementRows } from './statementRows';
import { breakdownRetry, B as T } from './breakdownStrings';
import type { DateRange, MoneyChange, Period } from './summary';
import { previousName, previousRange } from './summary';
import { WhyChanged } from './WhyChanged';

const ARROW = { up: '▲', down: '▼', same: '■' } as const;
const whole = (c: number) =>
  c % 100 === 0 ? formatCentavos(c).replace(/\.00$/, '') : formatCentavos(c);
/** Loss values show with the minus the screen uses everywhere ("−$2,500"). */
const money = (c: number) => (c < 0 ? `−${whole(-c)}` : whole(c));

interface Loaded {
  key: string;
  now: IncomeStatement;
  before: IncomeStatement;
}

/**
 * Finanzas › Desglose (#1114): the income statement as a table, this period against the previous
 * one (the same window rule as Resumen). It reads `GET /v1/finance/income-statement` twice, in
 * parallel; nothing is computed here but differences and shares of sales.
 */
export function Breakdown({
  admin,
  period,
  range,
  place,
}: {
  admin: AdminContextValue;
  period: Period;
  range: DateRange;
  /** '' = every branch. */
  place: string;
}) {
  const { api, onExpired } = admin;
  const key = `${range.start}:${range.end}:${place}`;
  const fetchIt = useCallback(async (): Promise<Loaded> => {
    const where = (r: DateRange) => ({
      start: r.start,
      end: r.end,
      granularity: 'total' as const,
      ...(place === '' ? {} : { location_id: place }),
    });
    const [now, before] = await Promise.all([
      api.call('getIncomeStatement', { query: where(range) }),
      api.call('getIncomeStatement', { query: where(previousRange(range)) }),
    ]);
    return { key, now, before };
  }, [api, key, range, place]);
  const { data, failed, reload } = useServerData(fetchIt, key, onExpired, T.error);
  const current = data !== null && data.key === key ? data : null;

  if (failed !== null && current === null) {
    return (
      <div className="stack">
        <p className="notice notice-error" role="alert">
          {failed}
        </p>
        <button type="button" className="btn btn-outline" onClick={reload}>
          {breakdownRetry}
        </button>
      </div>
    );
  }
  if (current === null) {
    return (
      <div className="finance-skeleton" role="status" aria-label={T.loading}>
        <span className="finance-bone" />
        <span className="finance-bone" />
        <span className="finance-bone" />
        <span className="finance-bone" />
      </div>
    );
  }
  const lines = current.now.total.lines;
  if (lines.net_sales === 0 && lines.expenses === 0 && lines.payroll === 0)
    return <p className="hint finance-empty">{T.empty[period]}</p>;
  const before = current.before.total.lines;
  return (
    <div className="finance-stack finance-why-board">
      <WhyChanged now={lines} before={before} period={period} was={previousName(range)} />
      <section className="finance-all card card-glass" aria-label={T.all}>
        <h2 className="finance-block-title">{T.all}</h2>
        <Table rows={statementRows(lines, before)} head={headers(period, range)} />
      </section>
    </div>
  );
}

function Diff({ change }: { change: MoneyChange }) {
  return (
    <span className={`finance-change tone-${change.tone}`} data-tone={change.tone}>
      <span aria-hidden="true">{ARROW[change.direction]}</span>{' '}
      {change.direction === 'same' ? T.same : `${change.sign}${whole(change.amount)}`}
      {/* the judgement is the colour on screen; a screen reader still hears it */}
      {change.tone === 'watch' && <span className="sr-only"> · {T.review}</span>}
    </span>
  );
}

function Cells({ r, detail }: { r: Row | DetailRow; detail?: boolean }) {
  const pct = 'pct' in r ? r.pct : null;
  const of100 = 'of100' in r ? r.of100 : null;
  return (
    <>
      <td className={`num mono${'loss' in r && r.loss ? ' is-loss' : ''}`}>{money(r.value)}</td>
      <td className="num mono muted">{money(r.previous)}</td>
      <td className="num">
        <Diff change={r.change} />
      </td>
      <td className="finance-of100">{detail ? '' : <Of100 pct={pct} pesos={of100} />}</td>
    </>
  );
}

/** "De cada $100": a small bar and the whole pesos ("$31"); the exact share is its accessible name. */
function Of100({ pct, pesos }: { pct: string | null; pesos: number | null }) {
  if (pct === null || pesos === null) return <span className="muted">—</span>;
  const n = Number(pct.replace('−', '-'));
  const whole = pesos;
  return (
    <span className="finance-of100-cell" title={`${pct}%`}>
      <span className="finance-of100-track" aria-hidden="true">
        <span
          style={{ width: `${Math.min(Math.abs(n), 100)}%` }}
          className={n < 0 ? 'is-negative' : undefined}
        />
      </span>
      <span className="mono">
        {whole < 0 ? '−' : ''}${Math.abs(whole)}
        <span className="sr-only"> ({pct}%)</span>
      </span>
    </span>
  );
}

/*
 * Phone (390): the table scrolls sideways INSIDE its own box with the "Renglón" column pinned, so
 * the page never scrolls and every figure of Excel's layout is still there; a stacked card list
 * would hide the previous column and the share the owner compares across rows.
 */
function Table({ rows, head }: { rows: Row[]; head: { current: string; previous: string } }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const flip = (k: string) => {
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(k)) next.add(k);
      return next;
    });
  };
  return (
    <div className="finance-table-wrap" role="region" aria-label={T.title} tabIndex={0}>
      <table className="finance-table" data-testid="breakdown">
        <caption className="sr-only">
          {T.title}, {head.current.toLowerCase()} contra {head.previous.toLowerCase()}
        </caption>
        <thead>
          <tr>
            <th scope="col">{T.line}</th>
            <th scope="col" className="num">
              {head.current}
            </th>
            <th scope="col" className="num">
              {head.previous}
            </th>
            <th scope="col" className="num">
              {T.diff}
            </th>
            <th scope="col">{T.ofSales}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <Fragment key={r.key}>
              <tr
                className={r.total ? 'is-total' : open.has(r.key) ? 'is-open' : undefined}
                data-row={r.key}
              >
                <th scope="row">
                  {r.detail.length > 0 ? (
                    <button
                      type="button"
                      className="finance-expander"
                      aria-expanded={open.has(r.key)}
                      onClick={() => {
                        flip(r.key);
                      }}
                    >
                      <span aria-hidden="true">{open.has(r.key) ? '▾' : '▸'}</span> {r.label}
                    </button>
                  ) : (
                    r.label
                  )}
                </th>
                <Cells r={r} />
              </tr>
              {open.has(r.key) &&
                r.detail.map((d) => (
                  <tr key={d.key} className="is-detail">
                    <th scope="row">{d.label}</th>
                    <Cells r={d} detail />
                  </tr>
                ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
