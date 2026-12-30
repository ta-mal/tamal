import { Fragment, useCallback, useState } from 'react';
import { type Dashboard, isApiError, type StatementPeriod } from '@tamal/api-client';
import { SlidePanel } from '../../../ui/SlidePanel';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import { PanelRows } from './SummaryBoard';
import { signedPesos } from './board';
import { B as T } from './breakdownStrings';
import { breakEven, type DetailRow, type Kinds, primeCost, statementRows } from './statement';
import { GapNotice } from './SummaryBlocks';
import { type Comparison, comparisonGap, type Gap } from './periods';
import { SUMMARY_ES as S } from './summaryStrings';

/** A change with its sign: "+" added to the profit, "−" took from it. */
const signed = (c: number) => (c > 0 ? `+${signedPesos(c)}` : signedPesos(c));
const toneOf = (effect: number) => (effect > 0 ? 'good' : effect < 0 ? 'bad' : 'neutral');

/** What the lines are compared with, when it was asked for. */
interface Against {
  cmp: Comparison;
  before: StatementPeriod;
  gap: Gap | null;
}

/**
 * The full account (#1354, #2058): every line of the income statement of the period on screen, in
 * a panel. With a comparison, each line says what it was and what it did to the profit.
 */
export function AccountPanel({
  admin,
  total,
  before,
  cmp,
  dashboard,
  onClose,
}: {
  admin: AdminContextValue;
  total: StatementPeriod;
  /** The compared period; null without a comparison, or when it could not be read. */
  before: StatementPeriod | null;
  cmp: Comparison | null;
  /** Null when it could not be read. */
  dashboard: Dashboard | null;
  onClose: () => void;
}) {
  const { api, onExpired } = admin;
  const fetchKinds = useCallback(
    async (): Promise<{ kinds: Kinds | null }> => ({
      // archived categories too: their past expenses keep their kind
      kinds: await api
        .listAll('listExpenseCategories', { query: { include_inactive: true } })
        .then((all): Kinds => new Map(all.map((c) => [c.id, c.kind])))
        .catch((e: unknown) => {
          if (isApiError(e) && e.status === 401) throw e;
          return null;
        }),
    }),
    [api],
  );
  const { data } = useServerData(fetchKinds, api, onExpired, S.error);
  const lines = total.lines;
  const against: Against | null =
    cmp === null || before === null ? null : { cmp, before, gap: comparisonGap(before) };
  const tickets = dashboard?.tickets.value ?? 0;
  const even = breakEven(lines, data?.kinds ?? null);
  const prime = primeCost(lines);
  return (
    <SlidePanel title={T.title} onClose={onClose}>
      {data === null ? (
        <div className="finance-skeleton" role="status" aria-label={S.loading}>
          <span className="finance-bone" />
          <span className="finance-bone" />
          <span className="finance-bone" />
        </div>
      ) : (
        <div className="finance-stack">
          {against !== null && <GapNotice gap={against.gap} name={against.cmp.name} />}
          <Table total={total} kinds={data.kinds} against={against} />
          <PanelRows
            rows={[
              {
                key: 'tickets',
                label: T.figures.tickets,
                value: dashboard === null ? '—' : tickets.toLocaleString('es-MX'),
              },
              {
                key: 'average',
                label: T.figures.average,
                value:
                  dashboard === null || tickets === 0
                    ? '—'
                    : signedPesos(dashboard.average_ticket.value),
              },
              {
                key: 'break-even',
                label: T.figures.breakEven,
                value: even === null ? '—' : signedPesos(even),
              },
              {
                key: 'prime',
                label: T.figures.prime,
                value: prime === null ? '—' : `${prime.toFixed(1)}%`,
              },
            ]}
          />
        </div>
      )}
    </SlidePanel>
  );
}

function Cells({
  r,
  pct,
  loss = false,
  against,
}: {
  r: DetailRow;
  /** Its % of the sales; left out on a line inside another. */
  pct?: string | null;
  loss?: boolean;
  against: Against | null;
}) {
  const amount = `num mono${loss ? ' is-loss' : ''}`;
  if (against === null) {
    return (
      <>
        <td className="num mono muted">
          {pct === undefined ? '' : pct === null ? '—' : `${pct}%`}
        </td>
        <td className={amount}>{signedPesos(r.value)}</td>
      </>
    );
  }
  const { cmp, gap } = against;
  // without costs, net sales still compare; with no sales, nothing does
  const compares = gap === null || (gap !== 'no-sales' && r.key === 'net_sales');
  return (
    <>
      <td className={amount}>
        {signedPesos(r.value)}
        <span className="finance-under">
          <span className="sr-only">{cmp.head.previous}: </span>
          <span aria-hidden="true">{cmp.tag ?? T.before} </span>
          {compares ? signedPesos(r.previous) : T.noData}
        </span>
      </td>
      <td className={`num mono tone-${compares ? toneOf(r.effect) : 'neutral'}`}>
        {compares ? signed(r.effect) : '—'}
      </td>
    </>
  );
}

function Table({
  total,
  kinds,
  against,
}: {
  total: StatementPeriod;
  kinds: Kinds | null;
  against: Against | null;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const flip = (k: string) => {
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(k)) next.add(k);
      return next;
    });
  };
  const rows = statementRows(total.lines, (against?.before ?? total).lines, kinds);
  const heads =
    against === null
      ? [T.ofSales, T.amount]
      : [against.cmp.head.current, against.gap === null ? T.effect : T.change];
  return (
    <div className="finance-table-wrap" role="region" aria-label={T.title} tabIndex={0}>
      <table className="finance-table" data-testid="breakdown">
        <thead>
          <tr>
            <th scope="col">{T.line}</th>
            {heads.map((h) => (
              <th key={h} scope="col" className="num">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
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
                  {T.hints[r.key] !== undefined && (
                    <span className="finance-hint">{T.hints[r.key]}</span>
                  )}
                  {against !== null && r.pct !== null && (
                    <span className="finance-under">{T.ofSalesShort(r.pct)}</span>
                  )}
                </th>
                <Cells r={r} pct={r.pct} loss={r.loss} against={against} />
              </tr>
              {open.has(r.key) &&
                r.detail.map((d) => (
                  <tr key={d.key} className="is-detail">
                    <th scope="row">
                      {d.label}
                      {d.note !== undefined && (
                        <span className="finance-note">
                          <span>{d.note[0]}</span>
                          <span>{d.note[1]}</span>
                        </span>
                      )}
                    </th>
                    <Cells r={d} against={against} />
                  </tr>
                ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
