import type { Permission, SalesReport } from '@tamal/api-client';

/**
 * #1757 (proposed, recommended default "ventas-hoy"; waiter loop r36): a manager's "Ventas de
 * hoy" on the tablet. Every figure is the server's (`GET /v1/reports/sales`, `group_by` `hour`
 * and `staff`, no dates): it decides which business day is today (its clock and the corte's
 * cutoff) and tells only who holds `reports.read`. The tablet never adds a sale up itself.
 */
export const SEES_TODAY_SALES: Permission = 'reports.read';

/** How often the screen asks the server again while it is open. */
export const TODAY_EVERY_MS = 60_000;

/** May a holder of `permissions` open it? The same rule the server applies. */
export function maySeeTodaySales(permissions: readonly string[]): boolean {
  return permissions.includes(SEES_TODAY_SALES);
}

/** "11 p. m." for the server's hour key `2026-12-27T23:00` (the location's own hour). */
export function hourLabel(key: string): string {
  const hour = Number(key.slice(11, 13));
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve} ${hour < 12 ? 'a. m.' : 'p. m.'}`;
}

export interface HourBar {
  key: string;
  label: string;
  amount: number;
  bills: number;
  /** The bar's length, 2 to 100, as a share of the busiest hour. */
  share: number;
}

export interface WaiterRow {
  id: string;
  name: string;
  amount: number;
  bills: number;
  tips: number;
}

export interface TodayView {
  /** The business day the server counted, `YYYY-MM-DD`. */
  day: string;
  /** "Vendido": the sales less what dish refunds gave back (the corte's "Venta neta"). */
  total: number;
  /** What the day's dish refunds gave back; 0 when none. */
  refunds: number;
  bills: number;
  tips: number;
  /**
   * #1994 (proposed, "fuga-gerente"): the closed bills a guest left without paying, and what they
   * still owe; the server's, already out of `total`. Zero from a server before it.
   */
  walkouts: { count: number; amount: number };
  hours: HourBar[];
  waiters: WaiterRow[];
}

type Row = SalesReport['rows'][number];

/**
 * TM-2030 (proposed, recommended default; waiter loop r105): a row's money less what dish
 * refunds gave back of it, as the corte's "Venta neta (con IVA)" is its sales less its
 * "Devoluciones". The server keeps the sale in `net_sales` and says the refunds apart
 * (`dish_refunds`), so the hours and the waiters add up to "Vendido". An older server sends no
 * `dish_refunds`: nothing is taken off.
 */
export function soldOf(row: Row): number {
  return row.net_sales - (row.dish_refunds ?? 0);
}

/** What the screen shows, from the server's two answers (the same total in both). */
export function todayView(byHour: SalesReport, byStaff: SalesReport): TodayView {
  const busiest = Math.max(0, ...byHour.rows.map(soldOf));
  return {
    day: byHour.start,
    total: soldOf(byHour.total),
    refunds: byHour.total.dish_refunds ?? 0,
    bills: byHour.total.tickets ?? 0,
    tips: byHour.total.tips ?? 0,
    walkouts: {
      count: byHour.total.walkouts_count ?? 0,
      amount: byHour.total.walkouts_amount ?? 0,
    },
    hours: byHour.rows.map((r) => {
      const amount = soldOf(r);
      // an hour that only gave back (a refund made later) has no bar
      const share =
        busiest === 0 || amount <= 0 ? 0 : Math.max(2, Math.round((amount / busiest) * 100));
      return { key: r.key, label: hourLabel(r.key), amount, bills: r.tickets ?? 0, share };
    }),
    waiters: byStaff.rows.map((r) => ({
      id: r.key,
      name: r.label,
      amount: soldOf(r),
      bills: r.tickets ?? 0,
      tips: r.tips ?? 0,
    })),
  };
}
