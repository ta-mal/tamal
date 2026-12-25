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
import { countedPayments, countsAsTicket, shiftsById, tableCashOf } from './shiftRules';
import { businessToday } from './orderDocs';
import { readState } from './orderStore';
import { onServerClock } from './serverClock';
import { qrInReviewIds } from './shiftReport';

/**
 * "Mi turno" (#1245, design 08 section 5.9: "my sales today, my tips by method"): one waiter's
 * own numbers for her business day, worked out on the device from the orders it holds, by the
 * corte's own rules (`shiftReport.ts`) cut to one person and one day.
 *
 * #1507 (proposed, recommended default "dia-de-negocio-mi-turno"): sales and tips count the
 * location's business today (`Order.business_date`, the cutoff applied), not the open shift, so
 * a cashier's close no longer takes them off her screen mid-service. The device keeps the day's
 * closed orders (the snapshot's `shift_orders` since contract 0.97.0, `pruneOrders`).
 *
 * - Sales: the paid checks (`closed`) of today that belong to the waiter now (`assigned_to`);
 *   `totals.total`, which has no tip.
 * - Tips: the live payments of the waiter's orders of today (a table still open included: the
 *   tip of a part already paid is theirs), by method. A payment a QR in review (#950) is no money
 *   in hand yet, so it is left out here as in the corte.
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
  /** False when no cash shift is open (her day's sales and tips still count, #1507). */
  hasShift: boolean;
  /** #1507: her paid checks of the business day, whichever shift took them. */
  sales: Centavos;
  billsPaid: number;
  /** Different tables the waiter had today, open or paid. */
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
   * #1511 (proposed, "cualquier-turno"): the open shifts her cash of `toHandIn` counts in, each
   * with what she still holds of it and who opened it (its drawer's cashier, by name when the
   * device knows it), the latest opened first. Any open shift's cashier can receive all of it.
   */
  toHandInShifts: { shiftId: string; cashier: string | null; amount: Centavos }[];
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
  /**
   * #1507: the location's business today (`businessDate` of now, its time zone and cutoff); null
   * when the device holds no location: then no sales or tips count.
   */
  today: string | null;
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
   * write-off settles none of what she holds, of the open shift or of a closed one
   * (`STANDING_MOVEMENTS`).
   */
  refusedMovementIds?: ReadonlySet<string>;
  /** #1511: the people the device knows, by id, to name the cashier of each open shift. */
  staffNames?: ReadonlyMap<string, string>;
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
  const hasShift = openList.length > 0;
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

  // #1507: her day, whatever shift took it (a closed one included)
  const today = input.today;
  const ofToday = (o: Order) => today !== null && o.business_date === today;
  const sold = mine.filter((o) => o.status === 'closed' && countsAsTicket(o) && ofToday(o));
  // The tips of the payments this person took on today's orders, whoever holds the table now.
  const tipped = here
    .filter(ofToday)
    .flatMap((o) =>
      (o.payments ?? [])
        .filter(
          (p) =>
            p.reversal == null &&
            !inReview.has(p.id) &&
            waiterAt(o, Date.parse(p.created_at)) === staffId,
        )
        .map((p) => ({ order: o, payment: p })),
    );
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
  // #1505: a cash movement the server refused (`cash_pending.refused`) settles nothing: it stored
  // none of it
  const refusedMoves = input.refusedMovementIds ?? new Set<string>();
  const standing = (input.movements ?? []).filter((m) => !refusedMoves.has(m.id));
  // #1449: her cash at the table in each open shift's money, less what its cashier received;
  // #1511: and less what another open shift's drawer received of it, by shift
  const toHandInShifts = [...openList]
    .sort((a, b) => Date.parse(b.opened_at) - Date.parse(a.opened_at) || (a.id < b.id ? -1 : 1))
    .map((s) => ({
      shiftId: s.id,
      cashier: input.staffNames?.get(s.opened_by) ?? null,
      amount:
        tableCashOf(
          s,
          here,
          standing,
          known,
          weekdays,
          countedPayments(s, here, known, weekdays).filter((p) => !inReview.has(p.id)),
        ).hands.find((h) => h.staffId === staffId)?.pending ?? ZERO,
    }))
    .filter((s) => s.amount > 0);
  const toHandIn = cappedSum(toHandInShifts.map((s) => s.amount));
  // #1474: the device drops a closed shift's orders, so what its close left with her is read
  // from the close (the first close stands, so a recount does not change it); #1487: less what a
  // later shift received of it (`from_shift_id`), so it goes once she handed it over (#1505: a
  // refused receipt or write-off settles none of it)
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
    toHandInShifts,
    writtenOffClosed,
  };
}

/**
 * Reads what `myShiftOf` needs from the device's database; `tabletNowMs` is the tablet's reading
 * of the instant whose business day counts (#1507), put on the server's clock (#1513,
 * `onServerClock`): the location's time zone and cutoff, as the orders' own `business_date`.
 */
export async function readMyShift(
  db: LocalDb,
  staffId: string,
  tabletNowMs: number = Date.now(),
): Promise<MyShift> {
  const [orders, shifts, pending, where, location, moves, people] = await Promise.all([
    heldOrders(db),
    heldShifts(db),
    db.query(`SELECT order_id AS id, refused IS NOT NULL AS refused FROM order_pending`),
    db.query(`SELECT value FROM local_state WHERE key = 'location_id'`),
    readState<Location>(db, 'location'),
    db.query(
      `SELECT doc, id IN (SELECT movement_id FROM cash_pending WHERE refused IS NOT NULL)
         AS refused FROM pos_cash_movement`,
    ),
    db.query(`SELECT id, name FROM staff`), // #1511: who opened each open shift
  ]);
  const locationId = String(where[0]?.value ?? '');
  const ids = (refused: boolean) =>
    new Set(pending.filter((row) => Boolean(row.refused) === refused).map((row) => String(row.id)));
  return myShiftOf({
    orders,
    shifts,
    staffId,
    locationId,
    // #1513 (proposed, recommended default): on the server's clock as the last pulls told it,
    // as the prune's `today` is (`server_time`); the tablet's own clock only before any answer
    today:
      location === null
        ? null
        : businessToday(location, new Date(onServerClock(tabletNowMs)).toISOString()),
    pendingOrderIds: ids(false),
    refusedOrderIds: ids(true),
    closedWeekdays: location?.closed_weekdays ?? [],
    movements: moves.map((row) => JSON.parse(String(row.doc)) as CashMovement),
    refusedMovementIds: new Set(
      moves
        .filter((row) => Boolean(row.refused))
        .map((row) => (JSON.parse(String(row.doc)) as CashMovement).id),
    ),
    staffNames: new Map(people.map((row) => [String(row.id), String(row.name)])),
  });
}
