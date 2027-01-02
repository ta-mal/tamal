import type { Location, Order, ShiftReport } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import type { TicketContext } from '@tamal/tickets';
import type { LocalDb } from '../db/types';
import { discountItems, reasonTotals } from './corteDiscounts';
import { businessToday, ofBusinessToday } from './orderDocs';
import { readState } from './orderStore';
import { readTicketContext } from './queries';
import { onServerClock } from './serverClock';
import { corteReasonWords, courtesyItems, keepBiggest } from './shiftReport';
import { countsAsTicket } from './shiftRules';
import { heldOrders } from './shiftStore';

/** The part of a corte that lists the discounts and courtesies (what `CorteDiscounts` reads). */
export type GivenReport = Pick<
  ShiftReport,
  | 'staff_names'
  | 'discounts'
  | 'courtesies'
  | 'discount_items'
  | 'discount_items_omitted'
  | 'courtesy_items'
  | 'courtesy_items_omitted'
  | 'discount_reasons'
  | 'courtesy_reasons'
>;

/**
 * TM-2345 (proposed, recommended default; blind loop r176): the discounts and courtesies of the
 * business day as "Ventas de hoy" shows them, worked out on the tablet from the closed bills it
 * holds at this location (the corte's own rules and centavo sums, no new figure), so it reads
 * like "Vendido". Reporting only.
 */
export function givenOfDay(input: {
  orders: readonly Order[];
  locationId: string;
  today: string | null;
  names: Readonly<Record<string, string>>;
}): GivenReport {
  const closed = input.orders.filter(
    (o) =>
      o.location_id === input.locationId &&
      o.status === 'closed' &&
      countsAsTicket(o) &&
      ofBusinessToday(o.business_date, input.today),
  );
  const courtesies = courtesyItems(closed);
  const discountsAll = discountItems(closed);
  const discounts = keepBiggest(discountsAll, (d) => BigInt(d.amount));
  const staff_names: Record<string, string> = {};
  const people = [...courtesies.kept, ...discounts].flatMap((r) => [r.by, r.authorized_by]);
  for (const id of people) {
    const name = id == null ? undefined : input.names[id];
    if (id != null && name !== undefined) staff_names[id] = name;
  }
  return {
    staff_names,
    discounts: cappedSum(closed.map((o) => o.totals.discount)),
    courtesies: cappedSum(courtesies.all.map((c) => c.amount)),
    discount_items: discounts,
    discount_items_omitted: discountsAll.length - discounts.length,
    courtesy_items: courtesies.kept,
    courtesy_items_omitted: courtesies.all.length - courtesies.kept.length,
    discount_reasons: reasonTotals(discountsAll),
    courtesy_reasons: reasonTotals(courtesies.all),
  };
}

/** What the screen needs: the lists and the words to print them. */
export interface TodayGiven {
  report: GivenReport;
  context: TicketContext;
}

/** The day's discounts and courtesies from the device's database; null without a location. */
export async function readTodayDiscounts(
  db: LocalDb,
  tabletNowMs: number = Date.now(),
): Promise<TodayGiven | null> {
  const location = await readState<Location>(db, 'location');
  const context = await readTicketContext(db);
  if (location === null || context === null) return null;
  const settings = await readState<Parameters<typeof corteReasonWords>[0]>(db, 'settings');
  const today = businessToday(location, new Date(onServerClock(tabletNowMs)).toISOString());
  const report = givenOfDay({
    orders: await heldOrders(db),
    locationId: location.id,
    today,
    names: context.staff,
  });
  return {
    report,
    context: { ...context, reasons: { ...context.reasons, ...corteReasonWords(settings ?? {}) } },
  };
}
