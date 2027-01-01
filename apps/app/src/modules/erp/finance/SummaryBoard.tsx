import { type CSSProperties, useId } from 'react';
import type { StatementPeriod } from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { SlidePanel } from '../../../ui/SlidePanel';
import {
  type Against,
  compares,
  type CostColors,
  type CostKey,
  type Costs,
  costDetail,
  costs,
  datesShort,
  exactPesos,
  marginText,
  notCompared,
  periodLabels,
  saidDifference,
  saidPoints,
  signedPesos,
} from './board';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import { LineChart } from '../LineChart';
import { B } from './breakdownStrings';
import { longDay, upper } from './daily';
import { monthLabel } from './expenses/month';
import { type ChartUnit, type ComparedPoint, datesText, difference, wholeMonths } from './periods';
import { Missing } from './SummaryBlocks';
import { isLoss, missingItems } from './summary';
import { SUMMARY_ES as T } from './summaryStrings';
import './board.css';

const profitName = (profit: number): string => (isLoss(profit) ? T.result.loss : T.board.profit);

/** What a figure was in the compared period, and the difference. Only the profit has a colour. */
function Before({
  against,
  isSales = false,
  was,
  more,
  tone,
}: {
  against: Against;
  isSales?: boolean;
  was: string;
  /** Null when there is no difference to say. */
  more: string | null;
  tone?: 'good' | 'bad' | undefined;
}) {
  if (against.lines === null) return <span className="board-before">{T.before.was('…')}</span>;
  if (!compares(against, isSales))
    return <span className="board-before">{notCompared(against)}</span>;
  return (
    <span className="board-before">
      <span>{T.before.was(was)}</span>{' '}
      {more !== null && <b className={tone && `tone-${tone}`}>{more}</b>}
    </span>
  );
}
/** "+$450 por día": the difference of an amount, per day when the periods last different days. */
const amountMore = (now: number, before: number, days: Against['days']): string => {
  const said = saidDifference(now, before, days);
  return days === null || said === T.before.same ? said : `${said} ${T.before.perDay}`;
};

/** Utilidad (it opens the full account), Ventas, Costos y gastos and Margen: the statement's own. */
export function Blocks({
  total,
  against,
  onAccount,
}: {
  total: StatementPeriod;
  /** Null when nothing is compared. */
  against: Against | null;
  onAccount: () => void;
}) {
  const l = total.lines;
  const was = against?.lines ?? null;
  const more = (now: number, before: number | undefined) =>
    before === undefined || against === null ? '' : amountMore(now, before, against.days);
  const moved = was === null ? 0 : difference(l.net_profit, was.net_profit, against?.days ?? null);
  const loss = isLoss(l.net_profit) ? ' is-loss' : '';
  return (
    <div className="board-blocks">
      <button
        type="button"
        className={`board-block is-profit${loss}`}
        aria-haspopup="dialog"
        onClick={onAccount}
      >
        <span>{profitName(l.net_profit)}</span>
        <Amount text={signedPesos(l.net_profit)} testId="profit" />
        {against !== null && (
          <Before
            against={against}
            was={signedPesos(was?.net_profit ?? 0)}
            more={more(l.net_profit, was?.net_profit)}
            tone={against.gap !== null || moved === 0 ? undefined : moved > 0 ? 'good' : 'bad'}
          />
        )}
        <Icon name="open" />
        <span className="sr-only">{T.board.account}</span>
      </button>
      {(
        [
          [
            'sales',
            T.board.sales,
            signedPesos(l.net_sales),
            signedPesos(was?.net_sales ?? 0),
            more(l.net_sales, was?.net_sales),
          ],
          [
            'costs',
            T.board.costs,
            signedPesos(costs(l).total),
            signedPesos(was === null ? 0 : costs(was).total),
            more(costs(l).total, was === null ? undefined : costs(was).total),
          ],
          [
            'margin',
            T.board.margin,
            marginText(l.net_margin_pct),
            marginText(was?.net_margin_pct),
            saidPoints(l.net_margin_pct, was?.net_margin_pct),
          ],
        ] as const
      ).map(([key, label, value, before, change]) => (
        <p
          key={key}
          className={`board-block is-${key}${key === 'margin' ? loss : ''}`}
          data-figure={key}
        >
          <span>
            {label}
            {key === 'sales' && <small> {T.board.noTax}</small>}
          </span>
          <Amount text={value} />
          {against !== null && (
            <Before against={against} isSales={key === 'sales'} was={before} more={change} />
          )}
        </p>
      ))}
    </div>
  );
}

/** A block's figure, on one line however long it is: its size goes by its length. */
function Amount({ text, testId }: { text: string; testId?: string }) {
  return (
    <strong
      className="mono"
      data-testid={testId}
      style={{ '--chars': text.length } as CSSProperties}
    >
      {text}
    </strong>
  );
}

/**
 * Sales and profit of each day, week or month of the period, as two lines. Each one is a button
 * as tall as the chart that opens its figures. A loss goes under the zero line, with its minus
 * sign and its own colour.
 */
export function LinesChart({
  periods,
  unit,
  today,
  before,
  onOpen,
}: {
  periods: readonly StatementPeriod[];
  unit: ChartUnit;
  today: string;
  /** The compared sales, a dashed line; null without them. */
  before: { dates: string; points: readonly (ComparedPoint | null)[] } | null;
  onOpen: (period: StatementPeriod) => void;
}) {
  const names = periodLabels(periods, unit, today);
  return (
    <LineChart
      title={`${T.chart.both} por ${T.chart.by[unit]}`}
      lines={[
        { tone: 'sales', label: T.board.sales, values: periods.map((p) => p.lines.net_sales) },
        { tone: 'profit', label: T.board.profit, values: periods.map((p) => p.lines.net_profit) },
      ]}
      before={
        before && {
          label: T.before.line(before.dates),
          values: before.points.map((p) => p?.sales ?? null),
        }
      }
      names={names}
      format={signedPesos}
      say={(i) => {
        const [sales, profit] = [periods[i]?.lines.net_sales, periods[i]?.lines.net_profit];
        const then = before?.points[i] ?? null;
        return [
          T.chart.point(
            names[i] ?? '',
            signedPesos(sales ?? 0),
            signedPesos(profit ?? 0),
            isLoss(profit ?? 0),
          ),
          ...(then === null ? [] : [T.before.point(datesShort(then), signedPesos(then.sales))]),
        ].join('. ');
      }}
      onOpen={(i) => {
        const period = periods[i];
        if (period !== undefined) onOpen(period);
      }}
    />
  );
}

/** Where the costs went: a ring with their total in the middle, and each one with its part. */
export function CostsRing({
  costs: { total, parts, divides },
  colors,
  against,
  onOpen,
}: {
  costs: Costs;
  colors: CostColors;
  /** Null when nothing is compared, or the costs cannot be. */
  against: Against | null;
  onOpen: (key: CostKey) => void;
}) {
  const id = useId();
  const amount = exactPesos(total);
  const was =
    against?.lines != null && compares(against, false) ? costs(against.lines).parts : null;
  let from = 0;
  return (
    <section className="board-costs card card-glass" aria-labelledby={id}>
      <h2 id={id}>{T.board.costs}</h2>
      <div className="board-ring">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle cx="60" cy="60" r="49" />
          {divides &&
            parts
              .filter((p) => p.value > 0)
              .map((p) => {
                const part = (p.value / total) * 100;
                const start = from;
                from += part;
                // a thin line of the card between two slices; a sliver still shows
                const long = part === 100 ? 100 : Math.max(part - 0.8, 0.4);
                return (
                  <circle
                    key={p.key}
                    data-part={p.key}
                    cx="60"
                    cy="60"
                    r="49"
                    pathLength={100}
                    strokeDasharray={`${long} ${100 - long}`}
                    strokeDashoffset={-start}
                    style={{ stroke: `var(--palette-${colors[p.key]})` }}
                  />
                );
              })}
        </svg>
        <p>
          <span>{T.total}</span>
          <strong
            className={
              amount.length > 12 ? 'mono is-longer' : amount.length > 9 ? 'mono is-long' : 'mono'
            }
            data-testid="costs-total"
          >
            {amount}
          </strong>
        </p>
      </div>
      <ul>
        {parts.map((p) => (
          <li key={p.key}>
            <button
              type="button"
              aria-haspopup="dialog"
              data-part={p.key}
              onClick={() => {
                onOpen(p.key);
              }}
            >
              <i style={{ background: `var(--palette-${colors[p.key]})` }} aria-hidden="true" />
              <span>{T.costs[p.key]}</span>
              <span className="mono">{p.share}</span>
              <strong className="mono">{exactPesos(p.value)}</strong>
              {against !== null && was !== null && (
                <Before
                  against={against}
                  was={signedPesos(was.find((b) => b.key === p.key)?.value ?? 0)}
                  more={amountMore(
                    p.value,
                    was.find((b) => b.key === p.key)?.value ?? 0,
                    against.days,
                  )}
                />
              )}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A short name and its figure on each line; the last one is what they add up to. */
export function PanelRows({
  rows,
}: {
  rows: readonly {
    key: string;
    label: string;
    value: string;
    loss?: boolean;
    strong?: boolean;
    note?: readonly string[] | undefined;
  }[];
}) {
  return (
    <dl className="board-rows">
      {rows.map((r) => (
        <div key={r.key} className={r.strong === true ? 'is-strong' : undefined}>
          <dt>
            {r.label}
            {r.note !== undefined && <small>{r.note.join(' · ')}</small>}
          </dt>
          <dd className={r.loss === true ? 'mono is-loss-value' : 'mono'}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One day, week or month of the chart: what it sold, what it cost and what it left. */
export function PeriodPanel({
  admin: { api, onExpired },
  place,
  period,
  before,
  unit,
  onClose,
  onOpenExpenses,
}: {
  admin: AdminContextValue;
  /** The branch on screen; empty is every one. */
  place: string;
  period: StatementPeriod;
  /** The compared sales of its place in the period. */
  before: ComparedPoint | null;
  unit: ChartUnit;
  onClose: () => void;
  onOpenExpenses: (() => void) | undefined;
}) {
  // the statement has no tickets: the dashboard of these same days does
  const { data: dashboard, failed } = useServerData(
    () =>
      api.call('getDashboard', {
        query: {
          start: period.start,
          end: period.end,
          ...(place === '' ? {} : { location_id: place }),
        },
      }),
    `${period.start}:${place}`,
    onExpired,
    T.error,
  );
  const pending = failed === null ? '…' : '—';
  const l = period.lines;
  const title =
    unit === 'day'
      ? upper(longDay(period.start))
      : unit === 'month' && wholeMonths(period) === 1
        ? monthLabel(period.start)
        : datesText(period);
  return (
    <SlidePanel title={title} onClose={onClose}>
      <div className="finance-stack">
        <PanelRows
          rows={[
            {
              key: 'sales',
              label: T.board.sales,
              value: exactPesos(l.net_sales),
              note: [T.board.noTax],
            },
            ...(before === null
              ? []
              : [
                  {
                    key: 'before',
                    label: T.before.sales,
                    value: exactPesos(before.sales),
                    note: [datesShort(before)],
                  },
                ]),
            ...costs(l).parts.map((p) => ({
              key: p.key,
              label: T.costs[p.key],
              value: exactPesos(p.value),
            })),
            {
              key: 'profit',
              label: profitName(l.net_profit),
              value: exactPesos(l.net_profit),
              loss: isLoss(l.net_profit),
              strong: true,
            },
          ]}
        />
        <PanelRows
          rows={[
            {
              key: 'tickets',
              label: B.figures.tickets,
              value: dashboard?.tickets.value.toLocaleString('es-MX') ?? pending,
            },
            {
              key: 'average',
              label: B.figures.average,
              value:
                dashboard === null
                  ? pending
                  : dashboard.tickets.value === 0
                    ? '—'
                    : signedPesos(dashboard.average_ticket.value),
            },
          ]}
        />
        <Missing items={missingItems(period.quality.missing_es ?? [])} onOpen={onOpenExpenses} />
      </div>
    </SlidePanel>
  );
}

/** What one cost is made of. */
export function CostPanel({
  cost,
  total,
  periods,
  unit,
  today,
  onClose,
}: {
  cost: CostKey;
  total: StatementPeriod;
  periods: readonly StatementPeriod[];
  unit: ChartUnit;
  today: string;
  onClose: () => void;
}) {
  const sum = costs(total.lines).parts.find((p) => p.key === cost)?.value ?? 0;
  return (
    <SlidePanel title={T.costs[cost]} onClose={onClose}>
      <PanelRows
        rows={[
          ...costDetail(cost, total, periods, unit, today).map((d) => ({
            ...d,
            value: exactPesos(d.value),
          })),
          { key: 'total', label: T.total, value: exactPesos(sum), strong: true },
        ]}
      />
    </SlidePanel>
  );
}
