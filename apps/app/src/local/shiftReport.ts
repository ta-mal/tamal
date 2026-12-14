import type {
  CashMovement,
  Centavos,
  Order,
  Payment,
  PaymentMethod,
  Shift,
  ShiftReport,
} from '@tamal/api-client';
import { sumCentavos } from '@tamal/money';
import { composeTicket, previewProfile, ticketToText } from '@tamal/escpos';
import { type TicketContext, shiftReportTicket } from '@tamal/tickets';
import type { LocalDb } from '../db/types';
import { readState } from './orderStore';
import { readTicketContext } from './queries';
import { expectedCash } from './shiftDocs';
import { ordersOfShift, paymentsOfShift } from './shiftStore';

/**
 * The corte of a shift as this tablet can work it out alone (contract 03 section 5.5, money
 * rule 14): the same `ShiftReport` the server computes, from the documents on the device, so
 * the cashier can read or print it with no network. The server recomputes it when it syncs.
 *
 * Simplified on purpose (TODO: follow-up issue "full corte on the tablet", see #175): a sale
 * counts in the shift where any of its payments was taken, courtesies and voids print as 0,
 * and cancelled or reopened orders are not counted. The money (methods, tips, expected cash,
 * movements, the count) is exact.
 */

export interface LocalReportInput {
  shift: Shift;
  orders: readonly Order[];
  payments: readonly Payment[];
  movements: readonly CashMovement[];
  names: Readonly<Record<string, string>>;
  locationName: string;
}

const METHOD_ORDER: PaymentMethod[] = ['cash', 'card', 'transfer', 'other'];

export function localShiftReport(input: LocalReportInput): ShiftReport {
  const { shift, movements } = input;
  const live = input.payments.filter(
    (p) => p.shift_id === shift.id && (p.reversal ?? null) === null,
  );
  const sold = input.orders.filter((order) => order.status === 'closed');
  const staffIds = new Set<string>([shift.opened_by, ...movements.map((m) => m.created_by)]);
  if (shift.close != null) staffIds.add(shift.close.by);
  const staff_names: Record<string, string> = {};
  for (const id of staffIds) {
    const name = input.names[id];
    if (name !== undefined) staff_names[id] = name;
  }
  const zero = 0 as Centavos;
  const byMethod = METHOD_ORDER.flatMap((method) => {
    const own = live.filter((p) => p.method === method);
    if (own.length === 0) return [];
    return [
      {
        method,
        count: own.length,
        amount: sumCentavos(own.map((p) => p.amount)),
        tips: sumCentavos(own.map((p) => p.tip ?? zero)),
      },
    ];
  });
  const close = shift.close ?? null;
  return {
    shift,
    location_name: input.locationName,
    cashier_name: input.names[shift.opened_by] ?? '',
    staff_names,
    orders_closed: sold.length,
    orders_cancelled: 0,
    orders_reopened: 0,
    net_sales: sumCentavos(sold.map((o) => o.totals.total)),
    tax: sumCentavos(sold.map((o) => o.totals.tax)),
    tips: sumCentavos(live.map((p) => p.tip ?? zero)),
    discounts: sumCentavos(sold.map((o) => o.totals.discount)),
    courtesies: zero,
    voids_count: 0,
    voids_amount: zero,
    by_method: byMethod,
    cash_movements: [...movements],
    opening_float: shift.opening_float,
    // A closed shift keeps the expected cash it was counted against.
    expected_cash:
      close === null ? expectedCash(shift, input.payments, movements) : close.expected_cash,
    counted_cash: close === null ? null : close.counted_cash,
    difference: close === null ? null : close.difference,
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
  )
    .map((row) => JSON.parse(String(row.doc)) as CashMovement)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1));
  const reasons = Object.fromEntries((await readCashReasons(db)).map((r) => [r.code, r.label]));
  const report = localShiftReport({
    shift,
    orders: await ordersOfShift(db, shiftId),
    payments: await paymentsOfShift(db, shiftId),
    movements,
    names: context.staff,
    locationName: context.location.name,
  });
  return { report, context: { ...context, reasons: { ...context.reasons, ...reasons } } };
}
