import { Fragment, useCallback, useId, useState } from 'react';
import { type IncomeStatement, isApiError, type StatementLines } from '@tamal/api-client';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import { B as T } from './breakdownStrings';
import {
  breakEven,
  type DetailRow,
  type Kinds,
  primeCost,
  type Row,
  statementRows,
} from './statement';
import { GapNotice, ResultFigure, SalesShare } from './SummaryBlocks';
import { type Comparison, comparisonGap, type Gap } from './periods';
import { type DateRange, isLoss, type Period, pesos, salesSplit } from './summary';
import { SUMMARY_ES as S } from './summaryStrings';

/** Whole pesos with the minus the screen uses ("−$2,500"). */
const money = (c: number) => (c < 0 ? `−${pesos(-c)}` : pesos(c));
/** A change with its sign: "+" added to the profit, "−" took from it. */
const signed = (c: number) => (c > 0 ? `+${money(c)}` : money(c));
const toneOf = (effect: number) => (effect > 0 ? 'good' : effect < 0 ? 'bad' : 'neutral');

interface Loaded {
  key: string;
  now: IncomeStatement;
  before: IncomeStatement;
  /** Null when the expense categories could not load. */
  kinds: Kinds | null;
}

/**
 * Finanzas › Desglose (#1354): the income statement in % of sales, this period against the compared
 * one (the same as Resumen), with the break-even point and the prime cost.
 */
export function Breakdown({
  admin,
  period,
  range,
  place,
  cmp,
  dates,
}: {
  admin: AdminContextValue;
  period: Period;
  range: DateRange;
  cmp: Comparison;
  /** The period's dates, as the hero says them. */
  dates: string;
  /** '' = every branch. */
  place: string;
}) {
  const { api, onExpired } = admin;
  const key = `${range.start}:${range.end}:${cmp.range.start}:${cmp.range.end}:${place}`;
  const { start: from, end: to } = cmp.range;
  const fetchIt = useCallback(async (): Promise<Loaded> => {
    const where = (r: DateRange) => ({
      start: r.start,
      end: r.end,
      granularity: 'total' as const,
      ...(place === '' ? {} : { location_id: place }),
    });
    const [now, before, kinds] = await Promise.all([
      api.call('getIncomeStatement', { query: where(range) }),
      api.call('getIncomeStatement', { query: where({ start: from, end: to }) }),
      // archived categories too: their past expenses keep their kind
      api
        .listAll('listExpenseCategories', { query: { include_inactive: true } })
        .then((all): Kinds => new Map(all.map((c) => [c.id, c.kind])))
        .catch((e: unknown) => {
          if (isApiError(e) && e.status === 401) throw e;
          return null;
        }),
    ]);
    return { key, now, before, kinds };
  }, [api, key, range, from, to, place]);
  const { data, failed, reload } = useServerData(fetchIt, key, onExpired, T.error);
  const current = data !== null && data.key === key ? data : null;

  if (failed !== null && current === null) {
    return (
      <div className="stack">
        <p className="notice notice-error" role="alert">
          {failed}
        </p>
        <button type="button" className="btn btn-outline" onClick={reload}>
          {T.retry}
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
  const gap = comparisonGap(current.before.total);
  return (
    <div className="finance-stack">
      <Result now={lines} before={before} dates={dates} was={cmp.name} gap={gap} />
      <GapNotice gap={gap} name={cmp.name} />
      <div className="finance-all card card-glass">
        <div className="finance-all-head">
          <h2 className="finance-block-title">{T.title}</h2>
          {gap === null && (
            <p>
              {T.legend.lead} <span className="tone-good">{T.legend.added}</span> ·{' '}
              <span className="tone-bad">{T.legend.took}</span>
            </p>
          )}
        </div>
        <Table
          rows={statementRows(lines, before, current.kinds)}
          head={cmp.head}
          before={cmp.tag ?? T.before}
          gap={gap}
        />
      </div>
      <div className="finance-cards">
        <BreakEvenCard lines={lines} kinds={current.kinds} />
        <PrimeCard now={lines} before={gap === null ? before : null} />
      </div>
    </div>
  );
}

function Result({
  now,
  before,
  dates,
  was,
  gap,
}: {
  now: StatementLines;
  before: StatementLines;
  dates: string;
  was: string;
  gap: Gap | null;
}) {
  const loss = isLoss(now.net_profit);
  const split = salesSplit(now);
  return (
    <section
      className={loss ? 'finance-hero finance-result is-loss' : 'finance-hero finance-result'}
      aria-label={loss ? S.result.loss : S.result.profit}
    >
      <ResultFigure
        profit={now.net_profit}
        sales={now.net_sales}
        previous={gap === null ? before.net_profit : null}
        gap={gap}
        dates={dates}
        was={was}
        testId="result"
      />
      {split !== null && <SalesShare split={split} />}
    </section>
  );
}

/** The colour of a row's share bar, the same as its part in "Cómo se reparten tus ventas". */
const PART: Partial<Record<string, string>> = {
  net_sales: 'sales',
  cost_of_goods: 'supplies',
  waste_value: 'supplies',
  inventory_shortage: 'supplies',
  gross_profit: 'gross',
  payroll: 'payroll',
  fixed: 'expenses',
  variable: 'expenses',
  expenses: 'expenses',
  card_fees: 'fees',
  net_profit: 'profit',
};

function Share({ row }: { row: Row }) {
  if (row.pct === null) return <span className="muted">—</span>;
  const width = Math.min(Math.abs(Number(row.pct.replace('−', '-'))), 100);
  return (
    <span className="finance-share">
      <span className="finance-share-track" aria-hidden="true">
        <span
          className={`part-${row.loss ? 'loss' : (PART[row.key] ?? 'gross')}`}
          style={{ width: `${width}%` }}
        />
      </span>
      <span className="mono">{row.pct}%</span>
    </span>
  );
}

function Cells({
  r,
  row,
  previousHead,
  before,
  compares,
}: {
  r: DetailRow;
  row?: Row;
  previousHead: string;
  before: string;
  /** False where there is nothing to compare with (#1374): no figure, no colour. */
  compares: boolean;
}) {
  const previous = compares ? money(r.previous) : T.noData;
  return (
    <>
      <td className={`num mono${row?.loss === true ? ' is-loss' : ''}`}>
        {money(r.value)}
        {/* a phone hides the previous column and says it here */}
        <span className="finance-under">
          <span className="sr-only">{previousHead}: </span>
          <span aria-hidden="true">{before} </span>
          {previous}
        </span>
      </td>
      <td className="finance-share-col">{row && <Share row={row} />}</td>
      <td className="num mono muted finance-previous">{previous}</td>
      <td className={`num mono finance-effect tone-${compares ? toneOf(r.effect) : 'neutral'}`}>
        {compares ? signed(r.effect) : '—'}
      </td>
    </>
  );
}

/** The first names inside an expense line: "renta, luz, gas". */
const inside = (detail: DetailRow[]) =>
  [...detail]
    .sort((a, b) => b.value - a.value)
    .slice(0, 4)
    .map((d) => d.label.toLocaleLowerCase('es-MX'))
    .join(', ');

/*
 * Phone (390): the previous column folds under this period's figure and the % of sales under the
 * concept, so three columns fit; if a very long figure does not, the table scrolls inside its own box.
 */
function Table({
  rows,
  head,
  before,
  gap,
}: {
  rows: Row[];
  head: { current: string; previous: string };
  before: string;
  gap: Gap | null;
}) {
  // without costs, net sales still compare; with no sales, nothing does
  const compares = (key: string) => gap === null || (gap !== 'no-sales' && key === 'net_sales');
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
            <th scope="col" className="num finance-share-col">
              {T.ofSales}
            </th>
            <th scope="col" className="num finance-previous">
              {head.previous}
            </th>
            <th scope="col" className="num">
              {gap === null ? T.effect : T.change}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const hint =
              T.hints[r.key] ??
              (r.key === 'card_fees' ? r.detail.map((d) => d.label).join(', ') : inside(r.detail));
            return (
              <Fragment key={r.key}>
                <tr
                  className={
                    r.total ? `is-total is-${r.key}` : open.has(r.key) ? 'is-open' : undefined
                  }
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
                        {r.label}&nbsp;<span aria-hidden="true">{open.has(r.key) ? '▾' : '▸'}</span>
                      </button>
                    ) : (
                      r.label
                    )}
                    {hint !== '' && <span className="finance-hint">{hint}</span>}
                    {/* a phone hides the % column and says it here */}
                    {r.pct !== null && (
                      <span className="finance-under">{T.ofSalesShort(r.pct)}</span>
                    )}
                  </th>
                  <Cells
                    r={r}
                    row={r}
                    previousHead={head.previous}
                    before={before}
                    compares={compares(r.key)}
                  />
                </tr>
                {open.has(r.key) &&
                  r.detail.map((d) => (
                    <tr key={d.key} className="is-detail">
                      <th scope="row">
                        {d.label}
                        {d.note !== undefined && (
                          <span className="finance-note">
                            <span>{d.note[0]}</span>
                            <i> · </i>
                            <span>{d.note[1]}</span>
                          </span>
                        )}
                      </th>
                      <Cells
                        r={d}
                        previousHead={head.previous}
                        before={before}
                        compares={compares(d.key)}
                      />
                    </tr>
                  ))}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function BreakEvenCard({ lines, kinds }: { lines: StatementLines; kinds: Kinds | null }) {
  const id = useId();
  const needed = breakEven(lines, kinds);
  const sales = lines.net_sales;
  const scale = needed === null ? 0 : Math.max(needed, sales, 1);
  const at = (c: number) => `${(c / scale) * 100}%`;
  return (
    <section className="finance-card card card-glass" aria-labelledby={id}>
      <h2 id={id} className="finance-block-title">
        {T.breakEven.title}
      </h2>
      <p className="hint">{T.breakEven.what}</p>
      {needed === null ? (
        <p data-testid="break-even-none">
          {sales <= 0
            ? T.breakEven.noSales
            : kinds === null
              ? T.breakEven.noKinds
              : T.breakEven.noRatio}
        </p>
      ) : (
        <>
          <p className="finance-card-value">
            <span className="mono" data-testid="break-even">
              {pesos(needed)}
            </span>
            <span className={`tone-${sales >= needed ? 'good' : 'bad'}`}>
              {sales >= needed
                ? T.breakEven.passed(pesos(sales - needed))
                : T.breakEven.short(pesos(needed - sales))}
            </span>
          </p>
          <div className="finance-even-bar" aria-hidden="true">
            <span className="is-costs" style={{ width: at(Math.min(sales, needed)) }} />
            {sales > needed && <span className="is-over" style={{ width: at(sales - needed) }} />}
            <i style={{ left: at(needed) }} />
          </div>
          <p className="finance-card-ticks hint">
            <span>{T.breakEven.covers}</span>
            <span>{T.breakEven.sold(pesos(sales))}</span>
          </p>
        </>
      )}
    </section>
  );
}

function PrimeCard({ now, before }: { now: StatementLines; before: StatementLines | null }) {
  const id = useId();
  const prime = primeCost(now, before);
  if (prime === null) return null;
  const { pct, previous, moved, high } = prime;
  return (
    <section className="finance-card card card-glass" aria-labelledby={id}>
      <h2 id={id} className="finance-block-title">
        {T.prime.title}
      </h2>
      <p className="hint">{T.prime.what}</p>
      <p className="finance-card-value">
        <span className="mono" data-testid="prime">
          {pct.toFixed(1)}%
        </span>
        {/* a rise inside the normal range is said, not alarmed */}
        {moved !== null && previous !== null && (
          <span className={`tone-${moved < 0 ? 'good' : moved > 0 && high ? 'bad' : 'neutral'}`}>
            {moved === 0
              ? T.prime.same(previous.toFixed(1))
              : (moved < 0 ? T.prime.better : T.prime.worse)(
                  Math.abs(moved).toFixed(1),
                  previous.toFixed(1),
                )}
          </span>
        )}
        {high && <span className="chip chip-warn">{T.prime.high}</span>}
      </p>
      {/* 0–80 %: the normal range is the band, the mark is this period */}
      <div className="finance-prime-scale" aria-hidden="true">
        <span />
        <i style={{ left: `${Math.min(pct, 80) * 1.25}%` }} />
      </div>
      <p className="finance-card-ticks hint">
        <span aria-hidden="true">0%</span>
        <span>{T.prime.range}</span>
        <span aria-hidden="true">80%</span>
      </p>
    </section>
  );
}
