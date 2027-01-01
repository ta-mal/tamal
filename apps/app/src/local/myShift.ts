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
import { addUsd, type HandInUsd, leftUsd, NO_USD } from './handInDollars';
import { heldOrders, heldShifts } from './shiftStore';
import { countedPayments, countsAsTicket, shiftsById, tableCashOf } from './shiftRules';
import { businessToday } from './orderDocs';
import { readState } from './orderStore';
import { onServerClock } from './serverClock';
import { qrInReviewIds } from './shiftReport';
import { waiterAt, waiterTipsOf } from './tipPayout';
import { handOverEnds, holderAtClose, salesByWaiter } from './waiterSales';
import { type HandedAway, handedAway } from './handedAway';
import { type HandedIn, handedInOf } from './handedIn';
import type { DayRule } from './storedLocation';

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
 * - Sales: #1640 (proposed, recommended default "venta-por-cobro"): of today's paid bills
 *   (`closed`), each payment's part of `totals.total` (no tip) is the sale of who held the table
 *   when it was taken, by the verified hand-overs the tips follow (`waiterSales.ts`); a bill is
 *   one "cuenta cobrada" of who held it when it closed.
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
  /**
   * #1806 review round 1: she holds it by the hand-overs the server counts (no hand-over it marked
   * gave it to her), so her "Cambiar mesero" moves its next tips (`handOverTipRule`).
   */
  confirmed: boolean;
  /** #1806: the name of who keeps its next tips by the counted hand-overs (null: unknown). */
  keeper: string | null;
}

/**
 * #1640: a paid bill of today that she and someone else sold (a table handed over between its
 * payments), with her part of it: "Mesa 5 · $75.00 cobrados antes de pasarla a Beto" (`gave`) or
 * "Mesa 5 · $75.00 · te la pasó Ana".
 */
export interface HandedBill {
  orderId: string;
  tableLabel: string | null;
  name: string | null;
  channel: Order['channel'];
  /** Her part of the sale. */
  amount: Centavos;
  /** She handed it on (someone else held it when it closed); else it was handed to her. */
  gave: boolean;
  /** The other person's name, when the device knows it. */
  other: string | null;
}

export interface MyShift {
  /** False when no cash shift is open (her day's sales and tips still count, #1507). */
  hasShift: boolean;
  /**
   * #1507: her day shows (else the "no shift" notice): a shift is open, or she has a paid bill,
   * a sale or a tip today (#1640: a sale on a bill someone else closed counts too).
   */
  hasDay: boolean;
  /** #1507: her paid checks of the business day, whichever shift took them (#1640: her part). */
  sales: Centavos;
  /** #1640: the paid bills she held when they closed. */
  billsPaid: number;
  /** #1640: the paid bills she sold part of with someone else, oldest first. */
  handedBills: HandedBill[];
  /**
   * #1806 (proposed, "propina-quien-cobra"): today's tables she handed on that someone else holds
   * now, with that person's name (`to`, null when the device does not know it): "propina: Pepe".
   */
  handedAway: (Omit<HandedAway, 'holder'> & { to: string | null })[];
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
   * over to the cashier yet ("Entrega $X al cajero"): what she took less what was received.
   * #1576: the cash for her sales only (`handInWorth`); her cash tips are hers.
   * #1474: plus what a closed shift's close left with her (`toHandInClosed`).
   */
  toHandIn: Centavos;
  /** TM-2105: the dollars in `toHandIn`, so Mi turno says what changes hands (`mineHandIn`). */
  toHandInUsd: HandInUsd;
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
  /**
   * #1576 (proposed, recommended default "propina-tuya"): the location's waiters collect at the
   * table (`Location.waiters_collect`), so Mi turno says what of her money is hers. False: none
   * of the three lines below shows.
   */
  collects: boolean;
  /** #1576: the cash tips she took at the table today: hers to keep, never in `toHandIn`. */
  cashTipsKept: Centavos;
  /** #1576: her card tips today the cashier has not paid her yet (paid at "Recibir"). */
  cardTipsOwed: Centavos;
  /** #1576: her card tips today a cashier already paid her from the drawer. */
  cardTipsPaid: Centavos;
  /**
   * #1632 (proposed, "como-tarjeta"): the cash tips taken into a drawer on her tables today that
   * the cashier has not paid her yet: in the drawer, not in her hand (paid at "Recibir").
   */
  drawerCashTipsOwed: Centavos;
  /** #1632: those a cashier already paid her from the drawer. */
  drawerCashTipsPaid: Centavos;
  /** #1708 (proposed, "spei-caja"): her transfer tips today the cashier pays at "Recibir". */
  transferTipsOwed: Centavos;
  transferTipsPaid: Centavos;
  /** #1708: her voucher and "Otro" tips today, the same way. */
  otherTipsOwed: Centavos;
  otherTipsPaid: Centavos;
  /**
   * #1592 (proposed, "pagada-sin-ganar"): her tips a cashier paid her whose payment was refunded
   * or reversed since: she has them, no longer earned, and a manager decides. Shown whatever
   * `collects` says (a payout happened).
   */
  paidReversedTips: Centavos;
  /** #1592: the folios of those payments' orders, oldest refund first, each once. */
  paidReversedFolios: string[];
  /** TM-2100: what she handed in today, a line per receipt (`handedIn.ts`), oldest first. */
  handedIn: HandedIn[];
  /** TM-2100: the location's day rule, to write the time of a receipt as Caja does. */
  dayRule: DayRule | null;
}

export interface MyShiftInput {
  /** TM-2100: the location's day rule (`MyShift.dayRule`). */
  dayRule?: DayRule | null;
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
  /** #1576: `Location.waiters_collect` (false when the device holds no location). */
  waitersCollect?: boolean;
  /** #1592: the location's business day of an instant, for a tip refunded today. */
  dayOf?: ((instant: string) => string | null) | undefined;
}

const ZERO = 0 as Centavos;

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

  // #1806: whether her "Cambiar mesero" moves the next tips, and who keeps them when it does not
  const keeperOf = (o: Order) => {
    const holder = holderAtClose(o);
    return {
      confirmed: holder === staffId,
      keeper: holder === null ? null : (input.staffNames?.get(holder) ?? null),
    };
  };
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
    ...keeperOf(o),
  }));

  // #1507: her day, whatever shift took it (a closed one included)
  const today = input.today;
  const ofToday = (o: Order) => today !== null && o.business_date === today;
  // #1640: today's paid bills, each one's sale split by who held the table at each payment; a
  // bill is the "cuenta cobrada" of who held it when it closed. Never `assigned_to`, so a
  // hand-over the server could not verify moves no sale, as it moves no tip
  const paidToday = here.filter((o) => o.status === 'closed' && countsAsTicket(o) && ofToday(o));
  const sold = paidToday.filter((o) => holderAtClose(o) === staffId);
  const parts = paidToday.flatMap((o) => {
    const shares = salesByWaiter(o);
    const amount = shares.get(staffId) ?? 0;
    return amount > 0 ? [{ order: o, amount: amount as Centavos, shares }] : [];
  });
  const handedBills: HandedBill[] = parts
    .filter(
      ({ order, shares }) =>
        holderAtClose(order) !== staffId || [...shares.keys()].some((who) => who !== staffId),
    )
    .sort(
      (a, b) =>
        Date.parse(a.order.opened_at) - Date.parse(b.order.opened_at) ||
        (a.order.id < b.order.id ? -1 : 1),
    )
    .map(({ order, amount }) => {
      const gave = holderAtClose(order) !== staffId;
      const ends = handOverEnds(order, staffId);
      const other = gave ? ends.gaveTo : ends.gotFrom;
      return {
        orderId: order.id,
        tableLabel: order.table_label ?? null,
        name: order.name ?? null,
        channel: order.channel,
        amount,
        gave,
        other: other === null ? null : (input.staffNames?.get(other) ?? null),
      };
    });
  // #1806: the tables she handed on today, and who collects their tips from now on
  const away = handedAway(here.filter(ofToday), staffId).map(({ holder, ...row }) => ({
    ...row,
    to: holder === null ? null : (input.staffNames?.get(holder) ?? null),
  }));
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
  for (const o of [...openOrders, ...sold, ...parts.map((x) => x.order)]) {
    if (o.table_id != null) tables.add(o.table_id);
  }
  // Every order of this person (any status), with a tip or a sale of theirs: what could be
  // unsynced.
  const involved = new Set(
    [...mine, ...tipped.map((t) => t.order), ...parts.map((x) => x.order)].map((o) => o.id),
  );
  const refused = input.refusedOrderIds ?? new Set<string>();
  // #1505: a cash movement the server refused (`cash_pending.refused`) settles nothing: it stored
  // none of it
  const refusedMoves = input.refusedMovementIds ?? new Set<string>();
  const standing = (input.movements ?? []).filter((m) => !refusedMoves.has(m.id));
  // #1449: her cash at the table in each open shift's money, less what its cashier received;
  // #1511: and less what another open shift's drawer received of it, by shift
  let toHandInUsd = NO_USD;
  const toHandInShifts = [...openList]
    .sort((a, b) => Date.parse(b.opened_at) - Date.parse(a.opened_at) || (a.id < b.id ? -1 : 1))
    .map((s) => {
      const hand = tableCashOf(
        s,
        here,
        standing,
        known,
        weekdays,
        countedPayments(s, here, known, weekdays).filter((p) => !inReview.has(p.id)),
      ).hands.find((h) => h.staffId === staffId);
      if (hand !== undefined && hand.pending > 0) toHandInUsd = addUsd(toHandInUsd, hand.usd);
      return {
        shiftId: s.id,
        cashier: input.staffNames?.get(s.opened_by) ?? null,
        amount: hand?.pending ?? ZERO,
      };
    })
    .filter((s) => s.amount > 0);
  const toHandIn = cappedSum(toHandInShifts.map((s) => s.amount));
  // #1474: the device drops a closed shift's orders, so what its close left with her is read
  // from the close (the first close stands, so a recount does not change it); #1487: less what a
  // later shift received of it (`from_shift_id`), so it goes once she handed it over (#1505: a
  // refused receipt or write-off settles none of it)
  const leftHers = leftHandIns(shifts, standing).filter((h) => h.staffId === staffId);
  const toHandInClosed = cappedSum(leftHers.map((h) => h.pending));
  // TM-2105: and the dollars in it, from the payments this device holds (`leftUsd`)
  const heldPayments = new Map(here.flatMap((o) => o.payments ?? []).map((p) => [p.id, p]));
  for (const h of leftHers) {
    const closed = shifts.find((s) => s.id === h.shiftId);
    if (closed !== undefined) {
      toHandInUsd = addUsd(toHandInUsd, leftUsd(closed, staffId, heldPayments));
    }
  }
  // #1502: what a manager wrote off of it is hers to hand over no more; she sees it said
  const writtenOffClosed = leftWrittenOff(shifts, standing, staffId);
  // #1576: what of her tips is in her hand, and what the cashier pays her
  // her business day, as the rest of Mi turno; the cashier's Caja also owes her card tips charged
  // into its own shift on an earlier day (`tipsOwedOf`)
  const tips = waiterTipsOf({
    orders: here,
    movements: standing,
    staffId,
    locationId,
    today,
    dayOf: input.dayOf,
  });

  const sales = cappedSum(parts.map((x) => x.amount));
  const tipsTotal = cappedSum(payments.map((p) => p.tip ?? ZERO));
  return {
    hasShift,
    hasDay: hasShift || sold.length > 0 || sales > 0 || tipsTotal > 0 || tips.paidReversedTotal > 0,
    sales,
    billsPaid: sold.length,
    handedBills,
    handedAway: away,
    tablesServed: tables.size,
    tips: tipsTotal,
    tipsByMethod,
    open,
    openOwed: cappedSum(open.map((t) => t.owed)),
    pendingOrders: [...involved].filter((id) => input.pendingOrderIds.has(id)).length,
    refusedOrders: [...involved].filter((id) => refused.has(id)).length,
    toHandIn: cappedSum([toHandIn, toHandInClosed]),
    toHandInUsd,
    toHandInClosed,
    toHandInShifts,
    writtenOffClosed,
    collects: input.waitersCollect ?? false,
    cashTipsKept: tips.cashKept,
    cardTipsOwed: tips.cardOwedTotal,
    cardTipsPaid: tips.cardPaid,
    drawerCashTipsOwed: tips.drawerCashOwedTotal,
    drawerCashTipsPaid: tips.drawerCashPaid,
    transferTipsOwed: tips.transferOwedTotal,
    transferTipsPaid: tips.transferPaid,
    otherTipsOwed: tips.otherOwedTotal,
    otherTipsPaid: tips.otherPaid,
    paidReversedTips: tips.paidReversedTotal,
    paidReversedFolios: [...new Set(tips.paidReversed.map((r) => r.folio))],
    handedIn: handedInOf({
      movements: standing,
      staffId,
      staffNames: input.staffNames,
      today,
      dayOf: input.dayOf,
      payments: heldPayments,
      shifts,
    }),
    dayRule: input.dayRule ?? null,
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
    dayOf: location === null ? undefined : (at: string) => businessToday(location, at),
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
    waitersCollect: location?.waiters_collect ?? false,
    dayRule: location,
  });
}
