/** The pure rules of Reportes › Ventas (#2062): what is asked for, and how its answers are said. */
import { decimal, type SalesReport } from '@tamal/api-client';
import { formatQty } from '@tamal/tickets';
import { addDays, dateMs, type DateRange, daysIn } from '../../../ui/dates';
import { hourLabel, soldOf } from '../../pos/today/todaySales';
import { chartUnit, difference } from '../periods';

/** The most days one request of `GET /v1/reports/sales` answers (`MAX_DAYS`, `sales_report.py`). */
export const ASK_DAYS = 7;
/**
 * The most days the page shows: 92 touch at most 14 weeks, so at most 14 requests and 14 points.
 * shortcut: the API gives no figures by day, so there is a request per point; upgrade to one
 * `group_by=day` when the server answers it.
 */
export const SEEN_DAYS = 92;

/** The days or the weeks (Monday to Sunday) of a period, one per point: each one can be asked for. */
export function slots(range: DateRange): DateRange[] {
  const byDay = chartUnit(range) === 'day';
  const found: DateRange[] = [];
  for (let start = range.start; start <= range.end;) {
    const weekday = (new Date(dateMs(start)).getUTCDay() + 6) % 7;
    const last = byDay ? start : addDays(start, 6 - weekday);
    const end = last > range.end ? range.end : last;
    found.push({ start, end });
    start = addDays(end, 1);
  }
  return found;
}

/**
 * What the compared period is asked for: the same days of the period for each point (null past its
 * end), and then the days left over, which are in "Antes" but have no place in the line.
 */
export function comparedSlots(
  now: readonly DateRange[],
  before: DateRange,
): { points: (DateRange | null)[]; rest: DateRange[] } {
  const from = now[0]?.start ?? before.start;
  const back = daysIn({ start: before.start, end: from }) - 1;
  const cut = (r: DateRange) => ({ ...r, end: r.end > before.end ? before.end : r.end });
  const points = now.map(({ start, end }) => {
    const first = addDays(start, -back);
    return first > before.end ? null : cut({ start: first, end: addDays(end, -back) });
  });
  const rest: DateRange[] = [];
  const last = now.at(-1)?.end ?? from;
  for (let start = addDays(last, 1 - back); start <= before.end; start = addDays(start, ASK_DAYS))
    rest.push(cut({ start, end: addDays(start, ASK_DAYS - 1) }));
  return { points, rest };
}

/** Asks for a few at a time: each one adds up every bill of its days on the server. */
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
