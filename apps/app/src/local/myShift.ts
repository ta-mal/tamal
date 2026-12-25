import type {
  CashMovement,
  Centavos,
  Location,
  Order,
  PaymentMethod,
  Shift,
} from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import type { LocalDb } from '../db/types';
import { amountLeft } from '../modules/pos/orders';
import { leftHandIns, leftWrittenOff } from './leftHandIns';
import { heldOrders, heldShifts } from './shiftStore';
import {
  countedPayments,
  countsAsTicket,
  isCounted,
  saleShiftId,
  shiftsById,
  tableCashOf,
} from './shiftRules';
import { readState } from './orderStore';
import { qrInReviewIds } from './shiftReport';

/**
 * "Mi turno" (#1245, design 08 section 5.9): one waiter's own numbers for the shift open now,
 * worked out on the device from the orders it holds, by the corte's own rules (`shiftReport.ts`)
 * cut to one person: the waiters' figures add up to the cashier's corte, to the centavo.
 *
 * - Sales: the paid checks (`closed`) that belong to the waiter now (`assigned_to`) and whose sale
 *   counts in an open shift (`saleShiftId`); `totals.total`, which has no tip.
 * - Tips: the live payments, into an open shift, of the waiter's orders (a table still open
 *   included: the tip of a part already paid is theirs), by method. A payment a QR in review
 *   (#950) is no money in hand yet, so it is left out here as in the corte.
 * - Open tables: the waiter's open orders, oldest first, with what each still owes.
 */

// The order of `PaymentMethod` in the contract, as the corte lists them.
const METHOD_ORDER: PaymentMethod[] = ['cash', 'card', 'transfer', 'voucher', 'other', 'qr'];

export interface OpenTable {
  orderId: string;
  tableId: string | null;
  /** The table's label as the order wrote it; null for takeout and quick sales. */
  tableLabel: string | null;
  /** #1246: the name of an order with no table, when it has one. */
  name: string | null;
  folio: string;
  channel: Order['channel'];
  openedAt: string;
  total: Centavos;
  /** What it still owes: the whole total, or the rest of a part-paid one (never negative). */
  owed: Centavos;
  /** Part of it is paid already. */
  partPaid: boolean;
}

export interface MyShift {
  /** False when no cash shift is open: there are no sales or tips to show yet. */
  hasShift: boolean;
  sales: Centavos;
  billsPaid: number;
  /** Different tables the waiter had in this shift, open or paid. */
  tablesServed: number;
  tips: Centavos;
  tipsByMethod: { method: PaymentMethod; amount: Centavos }[];
  open: OpenTable[];
  openOwed: Centavos;
  /** The person's orders that only this device holds so far (the server has not answered). */
  pendingOrders: number;
  /** The person's orders the server refused: kept here, not sent again as they are. */
  refusedOrders: number;
  /**
   * #1449: the cash she took at the table (`at_table`) in the open shift that she has not handed
   * over to the cashier yet ("Traes $X por entregar"): what she took less what was received.
   * #1474: plus what a closed shift's close left with her (`toHandInClosed`).
   */
  toHandIn: Centavos;
  /**
   * #1474: the part of `toHandIn` that closed shifts left with her (`ShiftClose.hand_ins_left`,
   * the closes this device still holds): no cashier receives it in Caja, a manager follows up.
   */
  toHandInClosed: Centavos;
  /**
   * #1502 (proposed, "dar-por-perdido"): what a manager wrote off of what closed shifts left with
   * her (the closes this device still holds): shown as written off, never in `toHandIn`.
   */
  writtenOffClosed: Centavos;
}

export interface MyShiftInput {
  orders: readonly Order[];
  /** The shifts the device holds (never a stale one). */
  shifts: readonly Shift[];
  staffId: string;
  locationId: string;
  /** `order_pending`: orders this device changed and the server has not confirmed. */
  pendingOrderIds: ReadonlySet<string>;
  /** `order_pending` rows the server refused: kept on the device, never sent again as they are. */
  refusedOrderIds?: ReadonlySet<string>;
  /** `Location.closed_weekdays`, for the drawer of a payment taken after its shift closed. */
  closedWeekdays?: readonly number[];
  /** The cash movements the device holds (the cashier's receipts of a waiter's cash, #1449). */
  movements?: readonly CashMovement[];
  /**
   * #1505: the movements the server refused (`cash_pending.refused`): a refused receipt or
   * write-off settles none of what a closed shift left with her (`STANDING_MOVEMENTS`).
   */
  refusedMovementIds?: ReadonlySet<string>;
}

const ZERO = 0 as Centavos;

/**
 * Who held the order when it was paid at `atMs`: the waiter before the first hand-over that came
 * after it, else the one the last hand-over before it named, else the current one. A tip stays
 * with the person who served the table when it was paid, even if the table is handed over later.
 */
function waiterAt(order: Order, atMs: number): string {
  const moves = (order.events ?? [])
    .flatMap((e) => {
      const { from, to } = e.data ?? {};
      return e.kind === 'waiter_changed' && typeof from === 'string' && typeof to === 'string'
        ? [{ id: e.id, at: Date.parse(e.at), from, to }]
        : [];
    })
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  const first = moves[0];
  if (first === undefined) return order.assigned_to;
  let who = first.from;
  for (const move of moves) {
    if (move.at > atMs) return who;
    who = move.to;
  }
  // #1275: after the last hand-over the order's own `assigned_to` answers: its clock is pushed
  // past the previous change, while an event carries the tablet's clock, so two quick hand-overs
  // from a fast tablet can leave the events in another order than the real one.
  return order.assigned_to;
}

export function myShiftOf(input: MyShiftInput): MyShift {
  const { staffId, locationId } = input;
  const weekdays = input.closedWeekdays ?? [];
  const shifts = input.shifts.filter((s) => s.location_id === locationId);
  const known = shiftsById(shifts);
  const openList = shifts.filter((s) => s.status === 'open');
  const openShifts = new Set(openList.map((s) => s.id));
  const hasShift = openShifts.size > 0;
  const here = input.orders.filter((o) => o.location_id === locationId);
  const mine = here.filter((o) => o.assigned_to === staffId);
  const inReview = qrInReviewIds(here);

  const openOrders = mine
    .filter((o) => o.status === 'open' && o.merged_into_order_id == null)
    .sort((a, b) => Date.parse(a.opened_at) - Date.parse(b.opened_at) || (a.id < b.id ? -1 : 1));
  const open: OpenTable[] = openOrders.map((o) => ({
    orderId: o.id,
    tableId: o.table_id ?? null,
    tableLabel: o.table_label ?? null,
    name: o.name ?? null,
    folio: o.folio,
    channel: o.channel,
    openedAt: o.opened_at,
    total: o.totals.total,
    owed: (amountLeft(o) ?? Math.max(0, o.totals.due)) as Centavos,
    partPaid: o.totals.paid > 0,
  }));

  const sold = hasShift
    ? mine.filter(
        (o) =>
          o.status === 'closed' &&
          countsAsTicket(o) &&
          openShifts.has(saleShiftId(o, shifts) ?? ''),
      )
    : [];
  // The tips of the payments this person took in the drawer of an open shift (the corte's
  // `isCounted`, so a payment taken after its shift closed is counted where the corte counts it),
  // whoever holds the table now.
  const tipped = hasShift
    ? here.flatMap((o) =>
        (o.payments ?? [])
          .filter(
            (p) =>
              p.reversal == null &&
              !inReview.has(p.id) &&
              openList.some((s) => isCounted(s, p, known, weekdays)) &&
              waiterAt(o, Date.parse(p.created_at)) === staffId,
          )
          .map((p) => ({ order: o, payment: p })),
      )
    : [];
  const payments = tipped.map((t) => t.payment);
  const tipsByMethod = METHOD_ORDER.flatMap((method) => {
    const amount = cappedSum(payments.filter((p) => p.method === method).map((p) => p.tip ?? ZERO));
    return amount > 0 ? [{ method, amount }] : [];
  });

  const tables = new Set<string>();
  for (const o of [...openOrders, ...sold]) if (o.table_id != null) tables.add(o.table_id);
  // Every order of this person (any status) or with a tip of theirs: what could be unsynced.
  const involved = new Set([...mine, ...tipped.map((t) => t.order)].map((o) => o.id));
  const refused = input.refusedOrderIds ?? new Set<string>();
  // #1449: her cash at the table in each open shift's money, less what its cashier received
  const toHandIn = hasShift
    ? cappedSum(
        openList.map(
          (s) =>
            tableCashOf(
              s,
              here,
              input.movements ?? [],
              known,
              weekdays,
              countedPayments(s, here, known, weekdays).filter((p) => !inReview.has(p.id)),
            ).hands.find((h) => h.staffId === staffId)?.pending ?? ZERO,
        ),
      )
    : ZERO;
  // #1474: the device drops a closed shift's orders, so what its close left with her is read
  // from the close (the first close stands, so a recount does not change it); #1487: less what a
  // later shift received of it (`from_shift_id`), so it goes once she handed it over; #1505: a
  // receipt or write-off the server refused settles none of it
  const refusedMoves = input.refusedMovementIds ?? new Set<string>();
  const standing = (input.movements ?? []).filter((m) => !refusedMoves.has(m.id));
  const toHandInClosed = cappedSum(
    leftHandIns(shifts, standing)
      .filter((h) => h.staffId === staffId)
      .map((h) => h.pending),
  );
  // #1502: what a manager wrote off of it is hers to hand over no more; she sees it said
  const writtenOffClosed = leftWrittenOff(shifts, standing, staffId);

  return {
    hasShift,
    sales: cappedSum(sold.map((o) => o.totals.total)),
    billsPaid: sold.length,
    tablesServed: tables.size,
    tips: cappedSum(payments.map((p) => p.tip ?? ZERO)),
    tipsByMethod,
    open,
    openOwed: cappedSum(open.map((t) => t.owed)),
    pendingOrders: [...involved].filter((id) => input.pendingOrderIds.has(id)).length,
    refusedOrders: [...involved].filter((id) => refused.has(id)).length,
    toHandIn: cappedSum([toHandIn, toHandInClosed]),
    toHandInClosed,
    writtenOffClosed,
  };
}

/** Reads what `myShiftOf` needs from the device's database. */
export async function readMyShift(db: LocalDb, staffId: string): Promise<MyShift> {
  const [orders, shifts, pending, where, location, moves] = await Promise.all([
    heldOrders(db),
    heldShifts(db),
    db.query(`SELECT order_id AS id, refused IS NOT NULL AS refused FROM order_pending`),
    db.query(`SELECT value FROM local_state WHERE key = 'location_id'`),
    readState<Location>(db, 'location'),
    db.query(
      `SELECT doc, id IN (SELECT movement_id FROM cash_pending WHERE refused IS NOT NULL)
         AS refused FROM pos_cash_movement`,
    ),
  ]);
  const locationId = String(where[0]?.value ?? '');
  const ids = (refused: boolean) =>
    new Set(pending.filter((row) => Boolean(row.refused) === refused).map((row) => String(row.id)));
  return myShiftOf({
    orders,
    shifts,
    staffId,
    locationId,
    pendingOrderIds: ids(false),
    refusedOrderIds: ids(true),
    closedWeekdays: location?.closed_weekdays ?? [],
    movements: moves.map((row) => JSON.parse(String(row.doc)) as CashMovement),
    refusedMovementIds: new Set(
      moves
        .filter((row) => Boolean(row.refused))
        .map((row) => (JSON.parse(String(row.doc)) as CashMovement).id),
    ),
  });
}
