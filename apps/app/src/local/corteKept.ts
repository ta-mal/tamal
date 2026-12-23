import type { Location, Shift, ShiftReport } from '@tamal/api-client';
import type { LocalDb, SqlStatement } from '../db/types';
import { readState } from './orderStore';
import { localShiftReport } from './shiftReport';
import { heldOrders, heldShifts } from './shiftStore';

/**
 * #1427: what a corte says about the sales of a shift, kept when the shift is closed.
 *
 * A pull drops the orders of a closed shift from the tablet (`apply.ts` `pruneOrders`), so a corte
 * worked out from the orders the tablet holds after that lists no sale and no payment method
 * (the drawer's expected cash stays right: the close keeps it). The cashier counted the shift
 * against those sales (contract 03 section 5.5, "a closed shift's report is what its cashier
 * counted"), so the tablet saves them with the close and reads them back whatever the pull
 * dropped. Later changes are in `after_close`, which is worked out from the orders as before.
 */

/** The fields of a `ShiftReport` that are a sum of the shift's orders and payments. */
export const SALES_FIELDS = [
  'orders_closed',
  'orders_cancelled',
  'orders_reopened',
  'net_sales',
  'tax',
  'tips',
  'discounts',
  'courtesies',
  'courtesy_items',
  'courtesy_items_omitted',
  'voids_count',
  'voids_amount',
  'by_method',
  'paid_not_in_sales',
  'sales_paid_elsewhere',
  'qr_in_review',
  'qr_in_review_omitted',
  'qr_in_review_amount',
  'qr_in_review_tips',
] as const satisfies readonly (keyof ShiftReport)[];

type Sales = Pick<ShiftReport, (typeof SALES_FIELDS)[number]>;

interface Kept {
  sales: Sales;
  staff_names: Record<string, string>;
}

const keyOf = (shiftId: string): string => `corte_sales:${shiftId}`;

/**
 * The statement that saves a closed shift's sales, worked out from the orders the tablet holds
 * at the close (in the same batch as the close).
 */
export async function keepSales(db: LocalDb, closed: Shift): Promise<SqlStatement> {
  const location = await readState<Location>(db, 'location');
  const report = localShiftReport({
    shift: closed,
    shifts: await heldShifts(db),
    orders: await heldOrders(db),
    movements: [],
    names: {},
    locationName: '',
    closedWeekdays: location?.closed_weekdays ?? [],
  });
  const shiftId = closed.id;
  const sales = Object.fromEntries(SALES_FIELDS.map((field) => [field, report[field]]));
  const kept: Kept = { sales: sales as unknown as Sales, staff_names: report.staff_names };
  return {
    sql: `INSERT OR REPLACE INTO local_state (key, value) VALUES (?, ?)`,
    params: [keyOf(shiftId), JSON.stringify(kept)],
  };
}

/** The report with the sales the cashier counted against, when this tablet kept them. */
export async function withKeptSales(
  db: LocalDb,
  shiftId: string,
  report: ShiftReport,
): Promise<ShiftReport> {
  if (report.shift.close == null) return report;
  const [row] = await db.query(`SELECT value FROM local_state WHERE key = ?`, [keyOf(shiftId)]);
  if (row === undefined) return report;
  const kept = JSON.parse(String(row.value)) as Kept;
  return {
    ...report,
    ...kept.sales,
    staff_names: { ...kept.staff_names, ...report.staff_names },
  };
}
