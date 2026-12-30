import { type CSSProperties, type ReactNode, useEffect, useRef } from 'react';
import type { SalesReport as Answer } from '@tamal/api-client';
import { DateRow } from '../../../ui/DateRow';
import { type DateRange, daysIn } from '../../../ui/dates';
import { GrowBar } from '../../../ui/GrowBar';
import { SlideTabs } from '../../../ui/SlideTabs';
import { useUrlParam } from '../../../useUrlParam';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import {
  datesShort,
  exactPesos,
  periodLabels,
  saidDifference,
  signedPesos,
} from '../finance/board';
import { SUMMARY_ES as F } from '../finance/summaryStrings';
import { LineChart } from '../LineChart';
import { type ChartUnit, chartUnit, datesText, difference } from '../periods';
import type { PageDates } from '../useDates';
import {
  added,
  ASK_DAYS,
  averageMore,
  averageOf,
  comparedSlots,
  countText,
  type Group,
  inBatches,
  isSame,
  rowsOf,
  type SalesRow,
  SEEN_DAYS,
  slots,
  type Sold,
  soldIn,
} from './sales';
import { SALES_ES as T } from './salesStrings';
import '../finance/finance.css';
import './sales.css';

/** The address-bar words of "Ventas por"; anything else is by day (or by week). */
const BY = { hora: 'hour', platillo: 'item', mesero: 'staff' } as const;
type By = keyof typeof BY;
const BYS = Object.keys(BY) as By[];
const parseBy = (raw: string): By | null => BYS.find((b) => b === raw) ?? null;

export interface ReportProps {
  admin: AdminContextValue;
  /** The branch on screen. */
  place: string;
  dates: PageDates;
  /** The choice of branch, for the end of the row of dates; absent with only one. */
  picker: ReactNode | undefined;
}

const averageText = (sold: Sold): string => {
  const average = averageOf(sold);
  return average === null ? '—' : signedPesos(average);
};
const saidCount = (n: number): string => (n > 0 ? `+${countText(n)}` : `−${countText(-n)}`);

/**
 * Reportes › Ventas (#2062): sales, bills and average ticket, over time, and the sales one way at
 * a time. Every amount is the server's (`GET /v1/reports/sales`), with tax and less what dish
 * refunds gave back, as "Ventas de hoy" and the corte say it.
 */
export function SalesReport({ admin, place, dates, picker }: ReportProps) {
  const { api, onExpired } = admin;
  const { today, range, mode, compared, uneven, row } = dates;
  const [by, setBy] = useUrlParam<By | ''>('por', parseBy, '');
  const unit = chartUnit(range);
  const tooLong = daysIn(range) > SEEN_DAYS;
  const asked = tooLong ? [] : slots(range);
  const ask = (r: DateRange, group: Group = 'hour'): Promise<Answer> =>
    api.call('getSalesReport', {
      query: {
        group_by: group,
        start: r.start,
        end: r.end,
        ...(place === '' ? {} : { location_id: place }),
      },
    });
  // any group has the days' total; the hours are the lightest answer
  const totals = async (ranges: readonly DateRange[]) =>
    (await inBatches(ranges, (r) => ask(r))).map(soldIn);

  const key = [range.start, range.end, place].join(':');
  const main = useServerData(
    async () => ({ key, parts: await totals(asked) }),
    key,
    onExpired,
    T.error,
  );
  const parts = main.data?.key === key ? main.data.parts : null;

  // the compared period is read apart, so turning it on or off never takes the figures away
  const beforeLong = daysIn(compared) > SEEN_DAYS;
  const compares = mode !== null && !tooLong && !beforeLong;
  const beforeKey = compares ? [key, compared.start, compared.end].join(':') : '';
  const past = useServerData(
    async () => {
      if (!compares) return null;
      const { points, rest } = comparedSlots(asked, compared);
      const placed = points.filter((p) => p !== null);
      const found = await totals([...placed, ...rest]);
      return {
        key: beforeKey,
        all: added(found),
        points: points.map((p) => (p === null ? null : (found[placed.indexOf(p)] ?? null))),
        dates: points,
      };
    },
    beforeKey,
    onExpired,
    T.errorBefore,
  );
  const before = compares && past.data?.key === beforeKey ? past.data : null;
  const noData = before !== null && before.all.tickets === 0 && before.all.sales === 0;
  const note =
    mode !== null && !tooLong && beforeLong
      ? T.tooLongBefore(SEEN_DAYS)
      : before === null
        ? null
        : noData
          ? F.gap['no-data'](datesText(compared))
          : uneven && F.before.days(...uneven);

  const sold = parts && added(parts);
  const comparing = compares && past.failed === null ? { all: before?.all ?? null, noData } : null;
  return (
    <div className="finance">
      <DateRow today={today} period={row.period} compare={{ ...row.compare, note }}>
        {picker}
      </DateRow>
      {tooLong ? (
        <p className="sales-limit">{T.tooLong(SEEN_DAYS)}</p>
      ) : (
        <>
          {parts === null || sold === null ? (
            main.failed === null ? (
              <Loading />
            ) : (
              <Failed text={main.failed} onRetry={main.reload} />
            )
          ) : (
            <>
              <Figures now={sold} before={comparing} days={uneven} />
              {compares && past.failed !== null && (
                <Failed text={past.failed} onRetry={past.reload} />
              )}
              {parts.length > 1 && sold.tickets > 0 && (
                <Charts
                  key={key}
                  slots={asked}
                  parts={parts}
                  unit={unit}
                  today={today}
                  before={noData ? null : before}
                />
              )}
            </>
          )}
          <section className="card card-glass sales-by">
            <div className="sales-by-head">
              <h2 id="sales-by">{T.by}</h2>
              <SlideTabs
                label={T.by}
                options={[
                  { value: '' as const, label: T.units[unit] },
                  ...BYS.map((value) => ({ value, label: T.groups[BY[value]] })),
                ]}
                value={by}
                onChange={setBy}
              />
            </div>
            {by !== '' && daysIn(range) > ASK_DAYS ? (
              <p className="sales-limit">{T.tooLongBy(BY[by], ASK_DAYS)}</p>
            ) : (
              parts !== null &&
              sold !== null &&
              (by !== '' ? (
                <Grouped
                  key={by}
                  group={BY[by]}
                  sold={sold}
                  ask={(group) => ask(range, group)}
                  askSold={() => totals(asked)}
                  onSold={(next) => {
                    main.change((d) => (d.key === key ? { key, parts: next } : d));
                    // it may share days with the period, or have got the same late bills
                    if (compares) past.reload();
                  }}
                  onExpired={onExpired}
                />
              ) : (
                <SalesTable
                  name={T.units[unit]}
                  count={T.tickets}
                  rows={periodLabels(asked, unit, today).map((name, i) => ({
                    key: asked[i]?.start ?? name,
                    name,
                    count: countText(parts[i]?.tickets ?? 0),
                    sales: parts[i]?.sales ?? 0,
                  }))}
                  total={{ count: countText(sold.tickets), sales: sold.sales }}
                />
              ))
            )}
          </section>
        </>
      )}
    </div>
  );
}

function Loading() {
  return (
    <div className="finance-skeleton" role="status" aria-label={T.loading}>
      <span className="finance-bone" />
      <span className="finance-bone finance-bone-hero" />
    </div>
  );
}

function Failed({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="stack">
      <p className="notice notice-error" role="alert">
        {text}
      </p>
      <button type="button" className="btn btn-outline" onClick={onRetry}>
        {T.retry}
      </button>
    </div>
  );
}

function Figures({
  now,
  before,
  days,
}: {
  now: Sold;
  /** Null when nothing is compared; `all` is null while it loads. */
  before: { all: Sold | null; noData: boolean } | null;
  days: PageDates['uneven'];
}) {
  const was = before?.all ?? null;
  const perDay = (said: string) => (days === null ? said : `${said} ${F.before.perDay}`);
  const more =
    was === null
      ? null
      : {
          // `difference` rounds to hundreds: a tenth of a bill counts as one
          tickets: difference(now.tickets * 1000, was.tickets * 1000, days) / 1000,
          average: averageMore(now, was),
        };
  const figures = [
    {
      key: 'sales',
      label: T.sales,
      value: signedPesos(now.sales),
      was: was && signedPesos(was.sales),
      more: was && perDay(saidDifference(now.sales, was.sales, days)),
    },
    {
      key: 'tickets',
      label: T.tickets,
      value: countText(now.tickets),
      was: was && countText(was.tickets),
      more: more && perDay(more.tickets === 0 ? F.before.same : saidCount(more.tickets)),
    },
    {
      key: 'average',
      label: T.average,
      value: averageText(now),
      was: was && averageText(was),
      // an average is already per bill
      more: more?.average == null ? null : saidDifference(more.average, 0, null),
    },
  ];
  return (
    <div className="board-blocks sales-figures">
      {figures.map((f) => (
        <p key={f.key} className={`board-block is-${f.key}`} data-figure={f.key}>
          <span>
            {f.label}
            {f.key === 'sales' && <small> {T.withTax}</small>}
          </span>
          <strong className="mono" style={{ '--chars': f.value.length } as CSSProperties}>
            {f.value}
          </strong>
          {before !== null && (
            <span className="board-before">
              {before.noData ? (
                F.before.noData
              ) : (
                <>
                  <span>{F.before.was(f.was ?? '…')}</span> {f.more !== null && <b>{f.more}</b>}
                </>
              )}
            </span>
          )}
        </p>
      ))}
    </div>
  );
}

function Charts({
  slots: asked,
  parts,
  unit,
  today,
  before,
}: {
  slots: readonly DateRange[];
  parts: readonly Sold[];
  unit: ChartUnit;
  today: string;
  before: { points: readonly (Sold | null)[]; dates: readonly (DateRange | null)[] } | null;
}) {
  const names = periodLabels(asked, unit, today);
  // the days past the chart's length are in "Antes" but have no place in the line
  const drawn = before?.dates.filter((d) => d !== null) ?? [];
  const [first, last] = [drawn[0], drawn.at(-1)];
  const chart = (
    tone: 'tickets' | 'average',
    figure: (s: Sold) => number | null,
    text: (n: number) => string,
  ) => {
    const say = (s: Sold | null | undefined) => {
      const value = s == null ? null : figure(s);
      return value === null ? '—' : text(value);
    };
    return (
      <LineChart
        title={T.chart(T[tone], unit)}
        lines={[{ tone, label: T[tone], values: parts.map(figure) }]}
        before={
          before && first && last
            ? {
                label: datesText({ start: first.start, end: last.end }),
                values: before.points.map((p) => (p === null ? null : figure(p))),
              }
            : null
        }
        names={names}
        format={text}
        say={(i) => {
          const then = before?.dates[i];
          return [
            T.point(names[i] ?? '', say(parts[i])),
            ...(then == null ? [] : [T.before(T.point(datesShort(then), say(before?.points[i])))]),
          ].join(', ');
        }}
      />
    );
  };
  return (
    <div className="board-charts sales-charts">
      {chart('tickets', (s) => s.tickets, countText)}
      {chart('average', averageOf, signedPesos)}
    </div>
  );
}

/** How many times it is read before giving up, when bills keep closing meanwhile. */
const TRIES = 3;

/**
 * The sales by hour, dish or waiter: the API answers each one for up to a week. It is read when it
 * is chosen, after the figures: if a bill closed since, the figures are read again (`onSold`), so
 * the page never says two totals. With new dates it is another one: it goes while they load.
 */
function Grouped({
  group,
  sold,
  ask,
  askSold,
  onSold,
  onExpired,
}: {
  group: Group;
  /** The total of the figures on screen. */
  sold: Sold;
  ask: (group: Group) => Promise<Answer>;
  askSold: () => Promise<Sold[]>;
  onSold: (parts: Sold[]) => void;
  onExpired: () => void;
}) {
  const turn = useRef(0);
  useEffect(
    () => () => {
      turn.current += 1;
    },
    [],
  );
  const {
    data: answer,
    failed,
    reload,
  } = useServerData(
    async () => {
      const mine = (turn.current += 1);
      let known = sold;
      let fresh: Sold[] | null = null;
      for (let i = 0; i < TRIES; i += 1) {
        const got = await ask(group);
        // the dishes count a refund on the day of its bill: the hours say what the figures say
        const now = group === 'item' ? await ask('hour') : got;
        const whole = got.total.net_sales === now.total.net_sales;
        if (whole && !isSame(soldIn(now), known)) {
          fresh = await askSold();
          known = added(fresh);
        }
        if (whole && isSame(soldIn(now), known)) {
          // one that was left behind says nothing
          if (fresh !== null && turn.current === mine) onSold(fresh);
          return got;
        }
      }
      throw new Error('bills keep closing');
    },
    group,
    onExpired,
    T.error,
  );
  if (answer === null)
    return failed === null ? <Loading /> : <Failed text={failed} onRetry={reload} />;
  const { total } = answer;
  const refunds = total.dish_refunds ?? 0;
  return (
    <SalesTable
      name={T.groups[group]}
      count={group === 'item' ? T.dishes : T.tickets}
      rows={rowsOf(answer)}
      total={{
        // the API adds up the bills, not the units
        count: group === 'item' ? null : countText(total.tickets ?? 0),
        sales: soldIn(answer).sales,
      }}
      refunds={group === 'item' && refunds > 0 ? { sold: total.net_sales, refunds } : undefined}
    />
  );
}

function SalesTable({
  name,
  count,
  rows,
  total,
  refunds,
}: {
  name: string;
  count: string;
  rows: readonly SalesRow[];
  total: { count: string | null; sales: number };
  /** What the API says was sold, and what refunds took out of these rows. */
  refunds?: { sold: number; refunds: number } | undefined;
}) {
  const most = Math.max(0, ...rows.map((r) => r.sales));
  if (rows.length === 0 && refunds === undefined) return <p className="sales-limit">{T.empty}</p>;
  return (
    <table className="finance-table sales-table" aria-labelledby="sales-by">
      <thead>
        <tr>
          <th scope="col">{name}</th>
          <th scope="col" className="num">
            {count}
          </th>
          <th scope="col" className="num">
            {T.sales}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <th scope="row">
              <div className="sales-name">
                <span>{r.name}</span>
                <GrowBar
                  parts={[{ id: 'sales', value: r.sales, color: 'var(--sales)' }]}
                  max={most}
                />
              </div>
            </th>
            <td className="num">{r.count}</td>
            <td className="num">{exactPesos(r.sales)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        {refunds !== undefined && (
          <>
            <tr>
              <th scope="row" colSpan={2}>
                {T.beforeRefunds}
              </th>
              <td className="num">{exactPesos(refunds.sold)}</td>
            </tr>
            <tr>
              <th scope="row" colSpan={2}>
                {T.refunds}
              </th>
              <td className="num">{exactPesos(-refunds.refunds)}</td>
            </tr>
          </>
        )}
        <tr className="is-total">
          <th scope="row">{T.total}</th>
          <td className="num">{total.count}</td>
          <td className="num">{exactPesos(total.sales)}</td>
        </tr>
      </tfoot>
    </table>
  );
}
