import type {
  CashMovement,
  Centavos,
  Location,
  Order,
  PaymentMethod,
  Shift,
  ShiftReport,
} from '@tamal/api-client';
import { cashDifference, sumCentavos } from '@tamal/money';
import { composeTicket, previewProfile, ticketToText } from '@tamal/escpos';
import { type TicketContext, shiftReportTicket } from '@tamal/tickets';
import type { LocalDb } from '../db/types';
import { readState } from './orderStore';
import { readTicketContext } from './queries';
import {
  countedAgainst,
  countedPayments,
  countsAsTicket,
  expectedCashOf,
  kitchenVoids,
  ordersTaken,
  saleShiftId,
  shiftsById,
  standingCount,
  standingFloat,
} from './shiftRules';
import { heldOrders, heldShifts } from './shiftStore';

/**
 * The corte of a shift as this tablet can work it out alone (contract 03 section 5.5, money
 * rule 14): the same `ShiftReport` the server computes from the same documents, so the cashier
 * can read or print it with no network. The server recomputes it when it syncs.
 *
 * Every number the server works out is worked out here by the same rules (`shiftRules.ts`),
 * proven on shared cases (`shiftReport.vectors.test.ts`): whose sale each order is, courtesies,
 * voids, cancelled and reopened orders, the money by method with its drawer, `paid_not_in_sales`
 * and `sales_paid_elsewhere`. Not worked out here, so left out (the server lists them):
 * `stray_payments`, `after_close`, `paid_into_closed` and `moved_sales`.
 * TODO: #832 work out the three lists a tablet can (`moved_sales` needs the server's receipts).
 */

export interface LocalReportInput {
  shift: Shift;
  /** The location's shifts the tablet holds (the open ones and those its payments name). */
  shifts: readonly Shift[];
  /** The location's orders the tablet holds. */
  orders: readonly Order[];
  movements: readonly CashMovement[];
  names: Readonly<Record<string, string>>;
  locationName: string;
  /** `Location.closed_weekdays`, for the register's next drawer. */
  closedWeekdays?: readonly number[];
}

// The order of `PaymentMethod` in the contract, as the server's report lists them.
const METHOD_ORDER: PaymentMethod[] = ['cash', 'card', 'transfer', 'voucher', 'other', 'qr'];
/** What the server prints for a person it does not know. */
const UNKNOWN_CASHIER = '?';
const ZERO = 0 as Centavos;

export function localShiftReport(input: LocalReportInput): ShiftReport {
  const { shift } = input;
  const weekdays = input.closedWeekdays ?? [];
  const known = shiftsById([
    ...input.shifts.filter((s) => s.location_id === shift.location_id),
    shift,
  ]);
  const ours = input.orders.filter((o) => o.location_id === shift.location_id);
  const taken = ordersTaken(shift, ours, known, weekdays);
  const sold = ours.filter((o) => saleShiftId(o, [...known.values()]) === shift.id);
  const tickets = sold.filter(countsAsTicket);
  const closed = tickets.filter((o) => o.status === 'closed');
  const inSales = new Set(closed.map((o) => o.id));
  const payments = countedPayments(shift, taken, known, weekdays);
  const inMoney = new Set(payments.map((p) => p.id));
  const movements = input.movements
    .filter((m) => m.shift_id === shift.id)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1));
  const voids = kitchenVoids(sold);
  const byMethod = METHOD_ORDER.flatMap((method) => {
    const own = payments.filter((p) => p.method === method);
    if (own.length === 0) return [];
    return [
      {
        method,
        count: own.length,
        amount: sumCentavos(own.map((p) => p.amount)),
        tips: sumCentavos(own.map((p) => p.tip ?? ZERO)),
      },
    ];
  });
  // A closed shift keeps the cash it was counted against: a pull drops the orders of a closed
  // shift (`apply.ts` `pruneOrders`), some or all, so the device cannot sum them again. What
  // changed after the count is the server's `after_close` (TODO: #832). While the shift is open
  // the sum is the server's (`expectedCashOf`, the same rules, proven on the shared cases).
  const expected =
    countedAgainst(shift) ?? expectedCashOf(shift, taken, movements, known, weekdays);
  const count = standingCount(shift);
  const people = new Set<string>([shift.opened_by, ...movements.map((m) => m.created_by)]);
  for (const m of movements) if (m.authorized_by != null) people.add(m.authorized_by);
  if (shift.close != null) people.add(shift.close.by);
  const staff_names: Record<string, string> = {};
  for (const id of people) {
    const name = input.names[id];
    if (name !== undefined) staff_names[id] = name;
  }
  return {
    shift,
    location_name: input.locationName,
    cashier_name: input.names[shift.opened_by] ?? UNKNOWN_CASHIER,
    staff_names,
    orders_closed: closed.length,
    orders_cancelled: tickets.filter((o) => o.status === 'cancelled').length,
    orders_reopened: tickets.filter((o) => (o.reopen_count ?? 0) > 0).length,
    net_sales: sumCentavos(closed.map((o) => o.totals.total)),
    tax: sumCentavos(closed.map((o) => o.totals.tax)),
    tips: sumCentavos(payments.map((p) => p.tip ?? ZERO)),
    discounts: sumCentavos(closed.map((o) => o.totals.discount)),
    courtesies: sumCentavos(
      closed.flatMap((o) =>
        (o.lines ?? [])
          .filter(
            (l) => l.void == null && l.superseded_by == null && l.discount?.kind === 'courtesy',
          )
          .map((l) => l.amounts.discount),
      ),
    ),
    voids_count: voids.count,
    voids_amount: voids.amount,
    by_method: byMethod,
    cash_movements: movements,
    opening_float: standingFloat(shift),
    expected_cash: expected,
    counted_cash: count,
    difference: count === null ? null : cashDifference(count, expected),
    paid_not_in_sales: sumCentavos(
      taken
        .filter((o) => !inSales.has(o.id))
        .flatMap((o) => countedPayments(shift, [o], known, weekdays).map((p) => p.amount)),
    ),
    sales_paid_elsewhere: sumCentavos(
      closed.flatMap((o) =>
        (o.payments ?? [])
          .filter((p) => p.reversal == null && !inMoney.has(p.id))
          .map((p) => p.amount),
      ),
    ),
  };
}

/** The corte as the lines of a 58 mm ticket, for reading on the screen (the paper is the same). */
export function shiftReportLines(report: ShiftReport, context: TicketContext, nowIso: string) {
  const ticket = shiftReportTicket({ report, printedAt: nowIso, context });
  return ticketToText(composeTicket(ticket, previewProfile(58)));
}

/** The reasons for a cash movement: code and words, in the settings' order. */
export async function readCashReasons(db: LocalDb): Promise<{ code: string; label: string }[]> {
  const settings = await readState<{
    cash_movement_reasons?: { code: string; label_es: string }[];
  }>(db, 'settings');
  return (settings?.cash_movement_reasons ?? []).map((r) => ({ code: r.code, label: r.label_es }));
}

/** The corte of one shift from the device, and what the ticket needs to name things. */
export async function readShiftReport(
  db: LocalDb,
  shiftId: string,
): Promise<{ report: ShiftReport; context: TicketContext } | null> {
  const shiftRow = (await db.query(`SELECT doc FROM pos_shift WHERE id = ?`, [shiftId]))[0];
  const context = await readTicketContext(db);
  if (shiftRow === undefined || context === null) return null;
  const shift = JSON.parse(String(shiftRow.doc)) as Shift;
  const movements = (
    await db.query(`SELECT doc FROM pos_cash_movement WHERE shift_id = ?`, [shiftId])
  ).map((row) => JSON.parse(String(row.doc)) as CashMovement);
  const reasons = Object.fromEntries((await readCashReasons(db)).map((r) => [r.code, r.label]));
  const location = await readState<Location>(db, 'location');
  const report = localShiftReport({
    shift,
    shifts: await heldShifts(db),
    orders: await heldOrders(db),
    movements,
    names: context.staff,
    locationName: context.location.name,
    closedWeekdays: location?.closed_weekdays ?? [],
  });
  return { report, context: { ...context, reasons: { ...context.reasons, ...reasons } } };
}
