/** The pure rules of Reportes › Ventas (#2062): what is asked for, and how its answers are said. */
import { decimal, type SalesReport } from '@tamal/api-client';
import { formatQty } from '@tamal/tickets';
import { addDays, dateMs, type DateRange, daysIn, isoDate } from '../../../ui/dates';
import { hourLabel, soldOf } from '../../pos/today/todaySales';
import { chartUnit, difference, isFirst, monthOf, monthsBefore } from '../periods';

/** The most days a grouping other than by day takes (`MAX_DAYS`, `sales_report.py`). */
export const ASK_DAYS = 7;

/**
 * The days, the weeks (Monday to Sunday) or the calendar months of a period, one per point, cut at
 * its ends. A year is the most that can be chosen (`MAX_DAYS`, `ui/dates`).
 */
export function slots(range: DateRange): DateRange[] {
  const unit = chartUnit(range);
  const found: DateRange[] = [];
  for (let start = range.start; start <= range.end;) {
    const weekday = (new Date(dateMs(start)).getUTCDay() + 6) % 7;
    const last =
      unit === 'day'
        ? start
        : unit === 'week'
          ? addDays(start, 6 - weekday)
          : isoDate(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(5, 7)), 0));
    const end = last > range.end ? range.end : last;
    found.push({ start, end });
    start = addDays(end, 1);
  }
  return found;
}

/**
 * The compared dates of each point, null past their end: the month as many months back when both
 * periods go by month from a 1st, else the same days of the period.
 */
export function comparedSlots(now: readonly DateRange[], before: DateRange): (DateRange | null)[] {
  const from = now[0]?.start ?? before.start;
  const last = now.at(-1)?.end ?? from;
  const months =
    chartUnit({ start: from, end: last }) === 'month' && isFirst(from) && isFirst(before.start)
      ? monthOf(from) - monthOf(before.start)
      : null;
  const days = daysIn({ start: before.start, end: from }) - 1;
  const back = (date: string) =>
    months === null ? addDays(date, -days) : monthsBefore(date, months);
  return now.map(({ start, end }) => {
    // a slot starts on a 1st or on the period's first day: its own day of the month stays
    const first = back(start);
    const to = back(end);
    return first > before.end ? null : { start: first, end: to > before.end ? before.end : to };
  });
}

/** Asks for a few at a time, to not send a list of requests at once. */
export async function inBatches<A, B>(
  items: readonly A[],
  ask: (item: A) => Promise<B>,
): Promise<B[]> {
  const AT_ONCE = 6;
  const found: B[] = [];
  for (let i = 0; i < items.length; i += AT_ONCE)
    found.push(...(await Promise.all(items.slice(i, i + AT_ONCE).map(ask))));
  return found;
}

/** What some days sold, with tax and less what dish refunds gave back, and in how many bills. */
export interface Sold {
  sales: number;
  tickets: number;
}
export const soldIn = ({ total }: Pick<SalesReport, 'total'>): Sold => ({
  sales: soldOf(total),
  tickets: total.tickets ?? 0,
});
/** What each slot sold, out of an answer by day. */
export const partsOf = (
  { rows }: Pick<SalesReport, 'rows'>,
  ranges: readonly DateRange[],
): Sold[] =>
  ranges.map((r) =>
    added(
      rows
        .filter((row) => row.key >= r.start && row.key <= r.end)
        .map((row) => soldIn({ total: row })),
    ),
  );
/** Days that do not repeat: their totals add up to the total of all of them. */
export const added = (parts: readonly Sold[]): Sold =>
  parts.reduce((sum, p) => ({ sales: sum.sales + p.sales, tickets: sum.tickets + p.tickets }), {
    sales: 0,
    tickets: 0,
  });

export const isSame = (a: Sold, b: Sold): boolean => a.sales === b.sales && a.tickets === b.tickets;

/** Sales over bills in whole pesos (as centavos), rounded once; null with no bills. */
export const averageOf = ({ sales, tickets }: Sold): number | null =>
  tickets === 0 ? null : difference(sales, 0, [tickets, 1]);
/** The difference between two averages, rounded once; null when one has no bills. */
export const averageMore = (now: Sold, before: Sold): number | null =>
  now.tickets === 0 || before.tickets === 0
    ? null
    : difference(now.sales, before.sales, [now.tickets, before.tickets]);

export type Group = 'hour' | 'item' | 'staff' | 'payment_method';
export interface SalesRow {
  key: string;
  name: string;
  /** Bills, or units of a dish. */
  count: string;
  sales: number;
  tips?: number;
}
export const countText = (n: number): string => n.toLocaleString('es-MX');

// shortcut: the default cutoff; read the branch's `business_day_cutoff` when one uses another
const DAY_STARTS = 5;
/** The hours of a business day in order: midnight comes after 11 p. m. */
const placeOf = (key: string): number => (Number(key.slice(11, 13)) + 24 - DAY_STARTS) % 24;

/** The rows of an answer. The same hour of several days is one row. */
export function rowsOf({ rows, group_by: group }: SalesReport): SalesRow[] {
  if (group === 'item')
    return rows.map((r) => {
      // TODO: #1859 a dish sold by weight in whole kilos reads as a count: the row has no unit
      const units = formatQty(r.units ?? decimal('0'));
      return {
        key: r.key,
        name: r.label,
        count: units.includes('.') ? `${units} kg` : units,
        sales: soldOf(r),
      };
    });
  if (group !== 'hour')
    return rows.map((r) => ({
      key: r.key,
      name: r.label,
      count: countText(r.tickets ?? 0),
      sales: soldOf(r),
      ...(group === 'payment_method' ? { tips: r.tips ?? 0 } : {}),
    }));
  const hours = new Map<number, { name: string; parts: Sold[] }>();
  for (const r of rows) {
    const at = placeOf(r.key);
    const hour = hours.get(at) ?? { name: hourLabel(r.key), parts: [] };
    hour.parts.push(soldIn({ total: r }));
    hours.set(at, hour);
  }
  return [...hours]
    .sort(([a], [b]) => a - b)
    .map(([at, { name, parts }]) => {
      const { sales, tickets } = added(parts);
      return { key: String(at), name, count: countText(tickets), sales };
    });
}
