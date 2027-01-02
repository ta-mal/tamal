import {
  type Centavos,
  hasPermission,
  type LineAllergy,
  type Location,
  type MenuItem,
  type ModifierGroup,
  type Order,
  type OrderLine,
  type PosStaff,
  type Station,
  type Table,
} from '@tamal/api-client';
import { discountAmount, orderDiscountBase } from '@tamal/money';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { lineStationsOf, partLine, partSent, partStationsOf, unsentStationsOf } from './comboParts'; // #1725
import {
  alreadyMade,
  type ChangeExtrasResult,
  changedFrom,
  changeExtrasLine,
  changeWords,
  modifiersFor,
  priceDrop,
} from './changeExtras'; // #1831
import type { LocalDb, SqlStatement } from '../db/types';
import { useSteadyWhilePressed } from '../lib/pressHold';
import { type PosContextValue, usePosContext } from '../modules/pos/PosContext';
import { billTicket, kitchenTicket, paper, receiptTicket } from '@tamal/tickets';
import { ticketRows } from '../modules/pos/order/lines';
import { type PayLinkCall, requestPayLink } from './payLink';
import { keyForMark, markOutWithVoid } from './voidMarkOut'; // TM-2330
import {
  currentPrintDriver,
  type PrintDriver,
  type PrintFailure,
  type PrintJob,
  type PrintOutcome,
} from '../print/queue';
import {
  changeOf,
  addLine,
  type Actor,
  closeIfPaid,
  cameToNothing,
  cancelCycle,
  cancelOrder,
  discountLine,
  type DiscountInput,
  discountOrder,
  instantOf,
  type LineInput,
  OFF_MENU_PIN_ABOVE,
  openOrder,
  PosError,
  recordBillShown,
  recordKitchenReprint,
  recordKitchenReroute,
  recordPrint,
  recordPrintFailed,
  removeLine,
  removeLineDiscount,
  removeOrderDiscount,
  reopenCycle,
  reopenOrder,
  saved,
  requireClosed,
  liveLineIds,
  replaceLine,
  sendLines,
  unprintedKitchenLines,
  uuidv7,
  voidedQty,
  voidLine,
  recordRemake,
  walkOut,
} from './orderDocs';
import { copyBillInto, repeatLines, type RepeatResult } from './orderRepeat';
import {
  type PinKeys,
  proveAuthorization,
  proveChangeFixAuthorization,
  proveDiscountAuthorization,
  proveDishRefundAuthorization,
  proveEventAuthorization,
  discountSignedOf,
  provePriceAuthorization,
  proveTipAuthorization,
  proveWalkoutAuthorization,
} from '../pin/pinCrypto';
import { undoCharge } from './undoCharge';
import { type InputFor, type Repriced, repriceUnsent } from './repriceUnsent'; // TM-2129
import { priceNotices } from './priceNotices'; // TM-2129
import { closeAtZero } from './closeAtZero'; // #1854
import { changeFixSigned, recordChangeFix } from './changeFixDocs';
import { atTable } from './handIn';
import {
  addPayment,
  isBigTipOn,
  type PaymentInput,
  reversePayment,
  type TakenMethod,
} from './paymentDocs';
import { changeNeedsTipProof, changePaymentMethod } from './changeMethod';
import { allStandingMovements } from './crossHandIns';
import { tipPaidOutOf } from './tipPayout';
import { moveLineTo } from './moveLine';
import { groupBills, splitByItem, splitBySeat, splitEqual, unsplit } from './splitDocs';
import {
  changeWaiter,
  discountedToCopy,
  joinNeedsDiscount,
  leaveTable,
  mergeBlock,
  mergeNeedsManager,
  mergeOrders,
  moveTable,
  sentToMove,
  setGuests,
  setName,
  spreadsBillDiscount,
} from './transferDocs';
import {
  dishStationOf,
  moveStationOf,
  recordAllergyChecked,
  recordEventVouched,
  recordKitchenReady,
  recordServed,
  replacementsAt,
  stationOf,
} from './kitchenDocs';
import { bySend, ticketLines } from './firstSends';
import { recordKitchenMoved } from './kitchenMoves'; // #1811
import { movesOf, readyLineIds, recordDishRecalled, recordKitchenRecalled } from './kitchenRecall';
import { recordDishRefund, recordWholeBillRefund, refundSigned } from './refundDocs';
import { billNow } from './dishRefund';
import { handsOutWithPayment, recordPickedUp } from './handedOutDocs';
import { kitchenWaitOf } from '../modules/pos/floor/kitchenWait';
import { type WholePart, wholeBillRefund } from './wholeBill';
import {
  type Catalog,
  type ClosedCheck,
  readAwaitingPickup,
  readCatalog,
  readClosedChecks,
  readKitchenStaff,
  readOrder,
  readPaymentShift,
  readStations,
  readTicketContext,
  readVoidInfo,
  type VoidInfo,
} from './queries';
import { redactOrderTexts } from './redactText';
import { replacesFor } from './remakeReplaces';
import { markWrites } from './availability';
import { copyPlan } from './foldIds';
import { rescueStranded } from './foldRescue';
import { joinTableBills } from './tableJoin';
import { holdLines } from './lineHold';
import { freesItself, releaseOrder } from './release';
import { heldFromKitchen } from './pickup';
import { recordKitchenFired, setPickup } from './pickupDocs';
import { recordTableAllergy, type TableAllergyInput } from './tableAllergyDocs';
import { setTableNote } from './tableNote';
import { addOwed, readOwed, removeOwed } from './pickupOwed';
import { pickupClock, scheduledText } from './pickupView';
import { onServerClock, stampedToServer, stampNow } from './serverClock';
import { localDb, localSync, useSyncState } from './store';
import { localWrites, notifyWrite } from './writes';

export { PosError } from './orderDocs';

/**
 * The one way the POS writes an order on the device. Each command reads the order, applies a
 * rule of `orderDocs.ts` and saves the result, its place in `order_pending` and (for a new
 * order) the folio counter in ONE transaction, then tells the screens. It resolves once the
 * change is on the disk: nothing here waits for the network. Commands run one after the other,
 * so five fast taps on a dish count five.
 *
 * A screen gives ids and what the person chose, never a price, a name or an amount: those are
 * copied from the menu on the device. The sync engine pushes what `order_pending` lists
 * (`outbox.ts`); a change clears a refusal, so a corrected order goes again.
 */

export interface DishInput {
  menuItemId: string;
  /** Whole, from 1. Left out: 1. */
  qty?: number;
  /** A dish sold by weight: the kilos as text, to the gram (#720). */
  weightKg?: string;
  /** An open-price dish: its price in centavos, per kilo when sold by weight (#720). */
  unitPrice?: number;
  /** #1930 (proposed): a dish not on the menu (`off_menu`): the name the waiter typed. */
  name?: string;
  /** #1930: a dish not on the menu: the station the waiter chose. */
  stationId?: string | null;
  options?: readonly { optionId: string; qty?: number }[];
  note?: string | null;
  /** #1547: the guest's allergy, marked with the note sheet's "Alergia" chips. */
  allergy?: LineAllergy | null;
  seat?: number | null;
  /** #1737: the current check of a split by dish, the one the waiter is ordering for. */
  checkId?: string | null;
  /**
   * #750 (proposed): an open price under the dish's floor allowed by a manager's PIN.
   * `keys` is what that PIN gave, used for the one proof of this line and zeroed whatever
   * happens, also when the line is refused.
   */
  priceApproval?: { staffId: string; keys: PinKeys };
  /**
   * TM-2117 (proposed): Cambiar on a dish with a discount whose price moves. The manager's PIN
   * gives it again on the new line; `keys` makes that one proof and is zeroed whatever happens.
   * Left out, a price approval's PIN serves (one PIN, not two), else the person must hold
   * `pos.discount`. Ignored when the dish charges the same: the discount goes as it was.
   */
  discountApproval?: { staffId: string; keys: PinKeys };
}

/**
 * #1038: the device's other printer a kitchen ticket goes to (its id), its name, and the name of
 * the printer behind the station (null when the station has none), for `print_rerouted`.
 */
export interface RerouteTarget {
  printerId: string;
  name: string;
  fromName: string | null;
}

export interface OrderCommands {
  /**
   * `orderId` null: opens the order of `tableId` (no table: takeout) in the same step as the
   * first dish, so a table nobody ordered at stays free. Returns the saved order.
   */
  addDish(
    target: {
      orderId: string | null;
      tableId: string | null;
      channel?: 'takeout' | 'counter';
      guests?: number | null;
      /** #1246: the name an order with no table opens with (said before the first dish). */
      name?: string | null;
      /** #1817 "+ Agregar": the paid take-out this new bill goes out with. */
      addOnOf?: string | null;
      /** #1883: the table note a table's order opens with (said before the first dish). */
      note?: string | null;
    },
    input: DishInput,
    options?: { merge?: boolean },
  ): Promise<Order>;
  /** A line nobody sent: another quantity, options, note or seat. */
  replaceDish(orderId: string, lineId: string, input: DishInput): Promise<Order>;
  /**
   * A line nobody sent, taken off the order. `free` (#1922, proposed, "liberar-mesa"): when it
   * was the last dish of a table's bill nothing came of and the waiter set nothing else on it
   * (`release.freesItself`), the table is freed in the same save (the bill is cancelled as a
   * release); the trash and the 5 s Deshacer of a dish just added pass it. Left out: the bill
   * stays open.
   */
  removeDish(orderId: string, lineId: string, options?: { free?: boolean }): Promise<Order>;
  /**
   * #1922 (proposed): "Liberar mesa" on the table's menu: an open table's bill with no dish left,
   * nothing sent and no payment, is cancelled as a release (no manager). Refused otherwise
   * (`table_not_empty`).
   */
  releaseTable(orderId: string): Promise<Order>;
  /**
   * #1241 "Repetir": the sent lines named come back as new unsent lines with the same options,
   * note and seat, at today's menu price; a dish sold out or gone is skipped and named. #1737:
   * after a split by dish they go on `checkId`, the current check, like any dish added.
   */
  repeatRound(
    orderId: string,
    lineIds: readonly string[],
    checkId?: string | null,
  ): Promise<RepeatResult>;
  /**
   * TM-1844 "Pedir lo mismo": every live dish of the bill `fromOrderId` (a closed one) comes back
   * as new unsent lines, with the same options, note and seat, at today's menu price, on the
   * order of `target.tableId` (a free table opens one; none: takeout, with the optional name). A
   * dish sold out or gone is skipped and named; with nothing copied no order is opened and
   * `order` is the old bill. Nothing is sent and the old bill is never touched.
   */
  orderSame(
    fromOrderId: string,
    target: { tableId: string | null; name?: string | null },
  ): Promise<RepeatResult>;
  /**
   * #169 (proposed): a discount (percent or amount) or a courtesy on one dish, sent or not, with
   * a reason. Needs `pos.discount` or a manager's PIN (`authorizer`, zeroed whatever happens).
   * A dish with a discount is not changed: take the discount off first.
   */
  discountLine(orderId: string, lineId: string, input: DiscountCommandInput): Promise<Order>;
  /**
   * TM-2277 (waiter loop r155): one percent or courtesy on several dishes, one manager PIN: each
   * dish gets its own discount, with its own proof signed by the key of that one PIN (zeroed
   * whatever happens). A dish that cannot take it is left as it was and listed in `skipped`
   * (a courtesy stays a courtesy); none that can is refused. Never a courtesy on some units.
   */
  discountLines(
    orderId: string,
    lineIds: readonly string[],
    input: DiscountCommandInput,
  ): Promise<DiscountLinesResult>;
  /** #169: a percent or an amount off the whole order; the same permission and PIN. */
  discountOrder(orderId: string, input: DiscountCommandInput): Promise<Order>;
  /** #169: takes a dish's discount or courtesy off. Needs no PIN: it only raises the price. */
  removeLineDiscount(orderId: string, lineId: string): Promise<Order>;
  /** #169: takes the order's discount off. */
  removeOrderDiscount(orderId: string): Promise<Order>;
  /**
   * A payment on one check, saved on the tablet and queued to push. It goes into this
   * tablet's open shift; with none open it is refused (`no_open_shift`). The payment that
   * leaves nothing due on any check closes the order in the same save (#174).
   *
   * #858 (proposed): a tip that makes the check's tips more than 30 % of its total needs a
   * person who holds `pos.discount`, or a manager's PIN in `authorizer` (its key makes the one
   * proof of this payment and tip and is zeroed whatever happens). With neither it is refused
   * here (`authorization_needed`); the server never refuses one, it flags `permission_missing`.
   */
  pay(orderId: string, input: PayCommandInput): Promise<Order>;
  /**
   * #174: prints the bill ("Cuenta") of an open order and records `precheck_printed` when it
   * came out. A printer that fails answers why and changes nothing.
   */
  printBill(orderId: string, checkId?: string): Promise<PrintOutcome>;
  /**
   * #1131: the bill was shown on the tablet and no paper came out (no printer, or it failed):
   * records `precheck_printed` with `on_screen: true`, so the table reads "Cuenta pedida".
   */
  billShown(orderId: string, checkId?: string): Promise<void>;
  /**
   * #172: divides the order in `parts` equal checks (2 to 20); the first checks take the leftover
   * centavos. Refused (`split_locked`) once any payment exists.
   */
  splitEqual(orderId: string, parts: number): Promise<Order>;
  /**
   * #172: each dish on the check number given in `placement` (line id to check number, 1..count).
   * Every check needs a dish. Refused (`split_locked`) once any payment exists. #1618: `shares`
   * gives a dish the two or more check numbers that share it in equal parts.
   */
  splitByItem(
    orderId: string,
    count: number,
    placement: Readonly<Record<string, number>>,
    shares?: Readonly<Record<string, readonly number[]>>,
  ): Promise<Order>;
  /**
   * #1289: one check per seat in use, the dishes with no seat shared evenly by the checks.
   * Refused (`split_locked`) once any payment exists.
   */
  splitBySeat(orderId: string): Promise<Order>;
  /** #172: back to one check. Refused (`split_locked`) once any payment exists. */
  unsplit(orderId: string): Promise<Order>;
  /**
   * #1695 "Juntar cuentas": the checks given split what they owe in equal parts, also after other
   * checks were paid (`groupBills`). Refused (`group_check_paid` and the like) for a check with a
   * payment standing; nothing paid changes.
   */
  groupChecks(orderId: string, checkIds: readonly string[]): Promise<Order>;
  /**
   * #1737 "Pasar a Cuenta 2": one dish whole onto another check of a split by dish (its check
   * fact). Refused (`move_line_paid`, `move_check_paid` and the like) when a payment stands on
   * its check or on that one.
   */
  moveLine(orderId: string, lineId: string, checkId: string): Promise<Order>;
  /**
   * #174: prints the receipt of a closed order (the cash drawer opens when cash was taken). The
   * first copy records `receipt_printed`, later ones `reprinted`. A printer that fails answers
   * why; the order stays closed.
   */
  printReceipt(orderId: string): Promise<PrintOutcome>;
  /**
   * #727: a copy of the receipt of an order closed earlier, asked for from the floor. Needs
   * `pos.pay`. Records `reprinted` (or `receipt_printed` when none ever came out) and never
   * opens the cash drawer.
   */
  reprintReceipt(orderId: string): Promise<PrintOutcome>;
  /**
   * "Enviar" (#166): groups the lines nobody sent by station, prints one kitchen ticket per
   * station through the print driver and, for each ticket that came out, marks its lines sent
   * (`sent_at`, and a `sent` event). A ticket that did not come out (`offline`, `paper_out`,
   * `cover_open`, `no_printer`) is `print_failed` but the lines are still marked sent and listed
   * in `unprinted` (ERMO 2026-12-19, #1130); one that may have come out (`timeout`) marks nothing
   * and is in `failed`. A line that was sent is never printed again. A dish with no station goes
   * to the first kitchen station (else the first station). Refuses (`no_stations`) when the device knows no station.
   */
  sendOrder(
    orderId: string,
    only?: readonly string[],
    /** D11: called with a station's name as its ticket goes to the printer, for the button. */
    onPrinting?: (stationName: string) => void,
    /**
     * #1714: which unsent dishes: `ready` (a plain Enviar, the default) leaves the dishes "En
     * espera"; `waiting` ("Enviar en espera") sends only those; `all` sends both (a bill paid
     * and closed leaves nothing waiting, `closeSteps`).
     */
    which?: SendWhich,
  ): Promise<SendResult>;
  /**
   * TM-2129: after a pull brought a new menu, this tablet's unsent lines of every open order take
   * the menu's price now (`repriceUnsent`), each under the name of the person who rang it, and
   * the screen is told (`priceNotices`). Needs no permission: it is the tablet keeping its own
   * lines at the menu's price. Resolves with how many orders changed.
   */
  repriceUnsent(): Promise<number>;
  /**
   * #1714 "En espera": holds the unsent dishes named (`held` true) to send later, or lets them
   * go. A fact of each line with its own clock (`changed_at.hold`); needs `pos.sell`.
   */
  holdDishes(orderId: string, lineIds: readonly string[], held: boolean): Promise<Order>;
  /**
   * #1038 "Sí, salió": the person saw the ticket of `stationId` come out after a `timeout`, so
   * its lines are marked sent without printing anything. `to`: the ticket had been sent to that
   * other printer (`rerouteKitchen` timed out), so the order also records `print_rerouted`.
   */
  confirmSent(
    orderId: string,
    stationId: string,
    lineIds: readonly string[],
    to?: RerouteTarget,
  ): Promise<void>;
  /**
   * #1038 "Reimprimir" after a `timeout`: a copy that says to prepare it if the first never
   * came out. The lines are marked sent once it comes out; a failure marks nothing. `to`: the
   * first went to that other printer (`rerouteKitchen` timed out), so the copy goes there too and
   * the order also records `print_rerouted` once it comes out.
   */
  reprintUnsure(
    orderId: string,
    stationId: string,
    lineIds: readonly string[],
    to?: RerouteTarget,
  ): Promise<PrintOutcome>;
  /**
   * #1038 "Enviar a <impresora>": the ticket of `stationId` for these unsent lines did not come
   * out, so it is printed (as the ticket, not a copy) on the device's other printer `to`. When it
   * comes out the lines are marked sent and the order records `print_rerouted` (contract 5.6); a
   * failure marks nothing and is `print_failed`. Refuses (`nothing_to_send`) lines already sent.
   */
  rerouteKitchen(
    orderId: string,
    stationId: string,
    lineIds: readonly string[],
    to: RerouteTarget,
  ): Promise<PrintOutcome>;
  /**
   * "Reimprimir comanda" (#166): a copy, marked as a copy, of the last ticket a station got for
   * this order (its lines that still count). Records `reprinted`, or `print_failed` when it did
   * not come out; marks nothing sent. Refuses (`nothing_sent`) a station that got nothing.
   * TM-2272 (design 5.8): with `sentEventId`, the copy is of that round's ticket (the `sent`
   * event of this station) and only its dishes: never billed, sent or queued again.
   */
  reprintKitchen(orderId: string, stationId: string, sentEventId?: string): Promise<PrintOutcome>;
  /**
   * #1036: a copy, marked as a copy, of the last cancellation ticket a station got for this
   * order. Records `reprinted`, or `print_failed`. Refuses (`nothing_voided`) a station whose
   * dishes were never cancelled.
   */
  reprintVoid(orderId: string, stationId: string): Promise<PrintOutcome>;
  /**
   * TM-1407: "Listo" on a Cocina ticket: adds `kitchen_ready` naming the lines of that ticket.
   * Nothing is printed and no line changes; every Cocina screen hides the ticket once synced.
   */
  markKitchenReady(
    orderId: string,
    stationId: string,
    lineIds: readonly string[],
    /** #1597: "Listo" on a REHACER ticket names its remake (`data.remake_ids`). */
    remakeIds?: readonly string[],
  ): Promise<Order>;
  /**
   * #1658 (proposed, recommended default): "Volver a cocina" on a ticket of Cocina's "Listas":
   * adds `kitchen_recalled` naming the "Listo" events that cleared it (`pos.kitchen`, like
   * "Listo"). The "Listo" stays as it was; every screen reads the ticket as not ready once synced.
   */
  recallKitchenReady(
    orderId: string,
    stationId: string,
    readyEventIds: readonly string[],
  ): Promise<Order>;
  /**
   * #1712 (proposed, recommended default "listo-por-platillo"): one dish of a ticket taken back
   * (a done dish tapped again on Cocina, or its "Volver a cocina" on Listas): adds
   * `kitchen_recalled` naming the "Listo" events that mark it and, in `line_ids`, only that dish
   * (`pos.kitchen`). The rest of those "Listo" events still count.
   */
  recallKitchenDish(
    orderId: string,
    stationId: string,
    lineId: string,
    readyEventIds: readonly string[],
  ): Promise<Order>;
  /**
   * #1811 (proposed, recommended default "pasar-a-estacion"): "Pasar a…" on a dish of a Cocina
   * ticket: adds `kitchen_moved` taking it from the station it is at to `toStationId`
   * (`pos.kitchen`, like "Listo"). It keeps its sent time and note; nothing is printed here (the
   * screen prints with `printKitchenMove` once its "Deshacer" time is over). Refuses a dish not
   * sent, cancelled, with a part at another station (`not_movable`), already ready where it is
   * (`dish_ready`), or a station this tablet does not know (`not_found`).
   */
  moveKitchenDish(
    orderId: string,
    lineId: string,
    toStationId: string,
  ): Promise<{ order: Order; eventId: string | null }>;
  /**
   * #1811: the ticket of a dish "Pasar a…" moved, at the station the move names, through the
   * kitchen print path, with its sent time and "PASÓ DE COCINA". A failure is `print_failed`
   * naming the dish; a move that no longer stands (taken back, moved on) prints nothing (null).
   */
  printKitchenMove(orderId: string, eventId: string): Promise<PrintOutcome | null>;
  /**
   * #1597 (proposed, "rehacer-libre"): "Rehacer" on a sent dish. Adds a `line_remade` event (who,
   * when, what changes, an optional reason; no manager's PIN, `pos.sell`) and prints a REHACER
   * ticket of that dish at its station by the kitchen print path; the bill does not change and a
   * paid check stays closed. A ticket that did not come out is `print_failed`; the remake stands.
   */
  remakeDish(orderId: string, lineId: string, input: RemakeDishInput): Promise<RemakeResult>;
  /**
   * #1831 (proposed, recommended default "cambiar-extras"): "Cambiar extras" on a sent dish. The
   * dish is voided and a line of the same dish with the new extras takes its place, sent when it
   * was (`changeExtras.ts`); the bill takes the new price. A lower price needs `pos.void` or a
   * manager's PIN (`authorizer.keys` makes the one proof of the void and is zeroed whatever
   * happens). The kitchen gets the change: a dish it already made as a REHACER, any other on a
   * ticket that replaces the earlier one ("CAMBIO: sin aguacate"). A ticket that did not come out
   * is `print_failed`; the change stands.
   */
  changeExtras(orderId: string, lineId: string, input: ChangeExtrasCommand): Promise<RemakeResult>;
  /**
   * #1547: "Revisado" on a Cocina ticket with a dish marked "Alergia": adds `allergy_checked`
   * naming those dishes (`pos.kitchen`, like "Listo"). The waiter's order shows "Revisado por
   * cocina" once synced. Nothing is printed and no line changes.
   */
  markAllergyChecked(
    orderId: string,
    stationId: string,
    lineIds: readonly string[],
    /** #1775: the table's allergy marks the ticket showed (`table_allergy_ids`). */
    tableAllergyIds?: readonly string[],
  ): Promise<Order>;
  /**
   * #1775 (proposed, recommended default): "Alergia en la mesa" from the order's header: adds a
   * `table_allergy` event (a waiter's act, `pos.sell`). Every dish of the order, sent or not,
   * shows it on Cocina and on the paper printed from now on. Nothing takes a mark off.
   */
  markTableAllergy(orderId: string, input: TableAllergyInput): Promise<Order>;
  /**
   * #1580: a manager vouches for a kitchen event of the order the server marked `unproven`, with
   * their PIN (`authorizer.keys` makes the one proof of this vouch and is zeroed whatever
   * happens): adds `event_vouched` naming it. The marked event keeps its mark.
   */
  vouchEvent(
    orderId: string,
    eventId: string,
    authorizer: { staffId: string; keys: PinKeys },
  ): Promise<Order>;
  /**
   * #1543: "Lista para servir" tapped on a table's tile: adds `served` naming those dishes (a
   * waiter's act, `pos.sell`). Nothing is printed and no line changes; every tile clears once synced.
   * #1550: `tappedAt` is when the chip was tapped (saved up to 5 s later, after "Deshacer"): the
   * event takes it, so the tapper's PIN session window is read at the tap; never later than now.
   * #1685: `remakeIds`, the REHACERs it serves of a dish a "Rehacer" replaced (`remake_ids`).
   * #1762: `eventId`, made at the tap: an order that already has that event is left as it is.
   */
  markServed(
    orderId: string,
    lineIds: readonly string[],
    tappedAt?: number,
    remakeIds?: readonly string[],
    eventId?: string,
  ): Promise<Order>;
  /**
   * #1762: a "Lista para servir" tap a closed page wrote down (`heldServes`) and could not save,
   * saved by the device when the tablet opens again: in the tapper's name (`by`, who must hold
   * `pos.sell` on this tablet's staff list), at the tap's time, with the tap's event id, so a tap
   * that was saved after all adds nothing.
   */
  saveHeldServedForDevice(mark: {
    orderId: string;
    lineIds: readonly string[];
    remakeIds?: readonly string[] | undefined;
    eventId: string;
    by: string;
    tappedAt: number;
  }): Promise<Order>;
  /**
   * #168: voids a line the kitchen received. A manager typed their PIN: `authorizer.keys` is
   * what that PIN gave, used for the one proof of this void and zeroed whatever happens. The
   * void, the manager and the proof are saved on the order and wait to be pushed.
   */
  voidDish(orderId: string, lineId: string, input: VoidDishInput): Promise<Order>;
  /**
   * TM-2330: a void with "Se acabó" and "Y marcar agotado": the manager's one PIN typing signs the
   * void and the dish's sold-out mark ("Por hoy"), two proofs by that manager at one moment. A
   * manager's PIN every time (D4: `authorization_needed` without one). `marked` is false when the
   * mark could not be made (the void stands).
   */
  voidDishSoldOut(
    orderId: string,
    lineId: string,
    input: VoidDishInput,
  ): Promise<{ order: Order; marked: boolean }>;
  /**
   * #168: cancels a whole open order. Once a station has a dish, or a payment was ever taken, a
   * manager must allow it: `authorizer.keys` makes the one proof of this cancel and is zeroed
   * whatever happens (`authorization_needed` without it). An order nothing came of needs nobody.
   * A payment that stands is refused (`order_has_payments`): reverse it first.
   */
  cancelOrder(orderId: string, input: CancelOrderInput): Promise<Order>;
  /**
   * #1994 (proposed, "fuga-gerente"): "Se fue sin pagar" on an open bill that owes money. A
   * manager who may void typed their PIN, every time: `authorizer.keys` makes the one proof of
   * the `walked_out` event and is zeroed whatever happens. The bill closes; its payments stay.
   */
  walkOut(orderId: string, input: WalkOutInput): Promise<Order>;
  /**
   * #727: reopens a closed check. A manager typed their PIN: `authorizer.keys` makes the one
   * proof of this reopen and is zeroed whatever happens. The check stays open (paid, nothing
   * due) until `closeAgain`.
   */
  reopenOrder(orderId: string, input: ReopenOrderInput): Promise<Order>;
  /**
   * #1679 (proposed, "devolver-platillo"): gives back dishes of a closed check on one of its
   * payments, the check staying closed. A manager who may void typed their PIN:
   * `authorizer.keys` makes the one proof of this refund and is zeroed whatever happens. Saves
   * one `dish_refunded` event for this tablet's open shift's drawer (`no_open_shift` with none),
   * with the amount the rule gives. For people who may take payments (`pos.pay`).
   */
  refundDish(orderId: string, input: RefundDishInput): Promise<Order>;
  /**
   * #1851 (proposed, "devolver-toda"): "Devolver toda la cuenta" on a closed bill: one manager's
   * PIN (`authorizer.keys`, zeroed whatever happens) makes one proof per payment with money left;
   * one `dish_refunded` per payment, all with one `whole_bill_id`. Refused (`refund_changed`)
   * when the bill no longer gives back `expectedParts`. For people who may take payments.
   */
  refundWholeBill(orderId: string, input: RefundWholeBillInput): Promise<Order>;
  /**
   * #1810 (proposed, "corregir-cambio"): "Corregir cambio" on a cash payment: adds one
   * `change_corrected` event with the change the guest really got; the payment is never
   * rewritten. With no `authorizer` the person must be the one who took the payment, hold
   * `pos.cash_movement`, and the payment must be in this tablet's open shift
   * (`authorization_needed` otherwise); with one, a manager who may reopen typed their PIN and
   * `authorizer.keys` makes the one proof of it, zeroed whatever happens.
   */
  fixChange(orderId: string, input: FixChangeInput): Promise<Order>;
  /** #727: closes a reopened check that is paid in full; any other check is left as it is. */
  closeAgain(orderId: string): Promise<Order>;
  /**
   * #1854 (proposed, "cerrar-en-cero"): "Cerrar cuenta · $0.00". Closes a bill its discounts or
   * courtesies leave at $0.00 with no payment (`closeAtZero`; `not_free` for one that owes, is
   * paid or is empty). For people who may take payments (`pos.pay`), like Cobrar.
   */
  closeAtZero(orderId: string): Promise<Order>;
  /**
   * #803: reverses one payment of an open order (a closed one is reopened first). A manager who
   * may void (`pos.void`) typed their PIN: `authorizer.keys` makes the one proof of this
   * reversal and is zeroed whatever happens. The payment stays with who, who allowed it and
   * why; the check owes the money again. For people who may take payments (`pos.pay`).
   */
  reversePayment(orderId: string, paymentId: string, input: ReversePaymentInput): Promise<Order>;
  /**
   * #1829 (proposed, "cambiar-forma-de-pago"): changes how a payment of a closed bill was paid,
   * with one manager's PIN (`pos.void`) and no reopening: its reversal and a new payment of the
   * same amount and tip, into this tablet's drawer. `authorizer.keys` makes the reversal's proof
   * (and a big carried tip's, #858) and is zeroed whatever happens. For `pos.pay`.
   */
  changePaymentMethod(
    orderId: string,
    paymentId: string,
    input: ChangeMethodCommandInput,
  ): Promise<Order>;
  /**
   * #1287: "Deshacer cobro". The person who took a cash or card payment (#1610) takes it back
   * within its method's `UNDO_CHARGE_WINDOWS_MS`, with no PIN: the payment is reversed and the check
   * reopened as one step (a new fact, nothing is deleted). Rejects with `undo_*` otherwise.
   */
  undoCharge(orderId: string, paymentId: string): Promise<Order>;
  /**
   * #170: moves an open order to a table nobody has (`table_taken` otherwise: that is a merge).
   * Writes `table_changed` and moves the table's clock. #1693: an order with no table (a bar
   * tab) moves too, and becomes a table order (channel "dine_in", with its own clock). No PIN.
   */
  moveTable(orderId: string, tableId: string): Promise<Order>;
  /**
   * #1693: "Deshacer" of a move that seated an order with no table: it leaves the table and
   * gets back `channel`, the one its move wrote as `from_channel`.
   */
  leaveTable(orderId: string, channel: Order['channel']): Promise<Order>;
  /** #1134: the guests of an open table order, one tap on a chip (1 to 99), or null to clear. */
  setGuests(orderId: string, guests: number | null): Promise<Order>;
  /**
   * #1883 "Nota de mesa": the note of an open table order ("Silla para bebé"); blank or null
   * clears it. Its own clock (`changed_at.note`), no event, no PIN.
   */
  setTableNote(orderId: string, note: string | null): Promise<Order>;
  /**
   * #1246: the optional name of an open order with no table; blank or null clears it. It has
   * its own clock (`changed_at.name`) and never blocks sending or paying.
   */
  setName(orderId: string, name: string | null): Promise<Order>;
  /**
   * #1649: "¿Para cuándo?" of an open take-out: the time the guest comes on this tablet's clock
   * (ISO), or null for "Ahora". It has its own clock (`changed_at.pickup`) and no event.
   */
  setPickup(orderId: string, pickupAt: string | null): Promise<Order>;
  /** #1649 "Mandar ya": the held dishes go to the kitchen now (one `kitchen_fired` event). */
  fireKitchen(orderId: string): Promise<Order>;
  /**
   * #1817 "Entregar": each paid take-out named (a bag and its "+ Agregar" bills) is handed over,
   * one `picked_up` each, no PIN (`pos.sell`). One already handed over is left as it is.
   */
  handOut(orderIds: readonly string[]): Promise<Order[]>;
  /**
   * #1649: prints the kitchen ticket of a `sent` event this tablet made while the order was held,
   * the same way "Enviar" prints, for the device's own timer (`ScheduledPrint`, mounted while
   * paired, locked or not): dishes already sent are no sale act, so it needs no person and no
   * `pos.sell`. It checks again what the timer checked: the event is this tablet's and still owed,
   * the order is not cancelled and no longer held. Leaves the event off the owed list first, so it
   * never prints twice; a failed print is told to the caller and not retried. Null: nothing to
   * print.
   */
  printHeldKitchenForDevice(orderId: string, eventId: string): Promise<PrintOutcome | null>;
  /** #170: hands an open order to an active person who may sell. Writes `waiter_changed`. */
  changeWaiter(orderId: string, staffId: string): Promise<Order>;
  /**
   * #170: joins `sourceId` into `targetId` in one save (contract 5.3 rule 17): both orders are
   * written together and pushed together. Dishes the kitchen already has are voided on the
   * source, which needs `pos.void`: a person without it passes a manager's PIN in `authorizer`
   * (`keys` is zeroed whatever happens), else `authorization_needed`. Returns the target.
   */
  mergeOrders(
    sourceId: string,
    targetId: string,
    authorizer?: { staffId: string; keys: PinKeys },
  ): Promise<Order>;
  /**
   * #1259: joins the open bills of one table that fold with nobody's PIN (nothing sent, paid or
   * discounted; `tableJoin.planJoin`), only the bills this device made: a bill is only ever
   * folded by the tablet that made it, so a dish is never copied twice. `auto` is the tablet's
   * own tidy-up (logged as automatic); `tap` is the "Unir" button. Returns the id of the bill that stays, or null when nothing folded.
   */
  joinTableBills(tableId: string, how: 'auto' | 'tap'): Promise<string | null>;
  /**
   * #1268: moves the dishes this device made that sit on a bill another tablet folded away to
   * the bill that one went into. Returns the ids of the open bills that took dishes.
   */
  rescueStrandedDishes(): Promise<string[]>;
}

export type PayCommandInput = Omit<PaymentInput, 'tipApproval' | 'fixed' | 'mayAllowBigTip'> & {
  authorizer?: { staffId: string; keys: PinKeys };
};

export type DiscountCommandInput = Omit<DiscountInput, 'authorizedBy' | 'authorizationProof'> & {
  authorizer?: { staffId: string; keys: PinKeys };
};

/**
 * TM-2277: what one Descuento for several dishes did. `skipped`: the dishes left as they were
 * and why (`courtesy_kept`: already a courtesy; else the refusal's code, e.g. `line_voided`,
 * `paid_over_total`).
 */
export interface DiscountLinesResult {
  order: Order;
  skipped: readonly { lineId: string; code: string }[];
}

export interface ReversePaymentInput {
  reasonCode: string;
  note: string | null;
  authorizer: { staffId: string; keys: PinKeys };
}

/** #1829: the method a closed bill's payment changes to, and the manager's PIN that allows it. */
export interface ChangeMethodCommandInput {
  method: TakenMethod;
  /** A transfer's tracking key (required) or a card's last digits (optional). */
  reference?: string | null;
  authorizer: { staffId: string; keys: PinKeys };
}

export interface ReopenOrderInput {
  reasonCode: string;
  note: string | null;
  authorizer: { staffId: string; keys: PinKeys };
}

/** #1679: what the cashier chose for "Devolver un platillo". */
export interface RefundDishInput {
  paymentId: string;
  items: readonly { lineId: string; qty: string }[];
  /** Give the payment's whole tip back too. */
  withTip: boolean;
  reasonCode: string;
  note?: string | null;
  authorizer: { staffId: string; keys: PinKeys };
}

/** #1851: "Devolver toda la cuenta": why, what the sheet said goes back, and the manager's PIN. */
export interface RefundWholeBillInput {
  reasonCode: string;
  /** What the sheet showed goes back from each payment, in its order (centavos). */
  expectedParts: readonly WholePart[];
  authorizer: { staffId: string; keys: PinKeys };
}

/** #1810: what the cashier typed for "Corregir cambio". */
export interface FixChangeInput {
  paymentId: string;
  /** The change the guest really got, in centavos. */
  changeGiven: number;
  authorizer?: { staffId: string; keys: PinKeys };
}

export interface CancelOrderInput {
  reasonCode: string;
  note: string | null;
  /**
   * #1036: asked once for the whole check when the kitchen has dishes: true when they were
   * already made (waste), false when not (stock goes back). Every sent dish is voided with it.
   * Needed whenever a manager's PIN is; left out for a check nothing came of.
   */
  wasPrepared?: boolean;
  authorizer?: { staffId: string; keys: PinKeys };
}

/** #1994: what "Se fue sin pagar" asks: an optional note and the manager's PIN. */
export interface WalkOutInput {
  note: string | null;
  authorizer: { staffId: string; keys: PinKeys };
}

/** #1597: what a remake changes ("Sin cebolla"; null: nothing) and why (a quick reason code). */
export interface RemakeDishInput {
  note: string | null;
  reasonCode: string | null;
  /**
   * #1725: which part of a combo is made again: the station of that part (its drink at Barra).
   * Left out or not one of the dish's stations: the dish's own part, as before.
   */
  stationId?: string;
}

/** #1597: the order with its remake, and what the printer did (null: nothing to print on). */
export interface RemakeResult {
  order: Order;
  outcome: PrintOutcome | null;
}

/** #1831: what "Cambiar extras" hands over: every option the dish keeps or gets, by id. */
export interface ChangeExtrasCommand {
  options: readonly { optionId: string; qty?: number }[];
  /** The manager who allowed a lower price with their PIN; null: none asked (or not needed). */
  authorizer: { staffId: string; keys: PinKeys } | null;
}

export interface VoidDishInput {
  reasonCode: string;
  note: string | null;
  wasPrepared: boolean;
  /** #1302: how many units of a line of several; none means all of them. */
  qty?: number;
  /**
   * The manager who typed their PIN. Null (#1216) when the person voiding holds `pos.void`
   * themselves: no one else's PIN, no proof; the void names only its `by`.
   */
  authorizer: { staffId: string; keys: PinKeys } | null;
  /** TM-2330: "Y marcar agotado" was on: the same PIN marks the dish agotado (`voidDishSoldOut`). */
  markSoldOut?: boolean;
}

/** What one "enviar" did, station by station. A failure never hides a station that printed. */
/** #1714: which unsent dishes a send takes (`OrderCommands.sendOrder`). */
export type SendWhich = 'ready' | 'waiting' | 'all';

export interface SendResult {
  /** Stations whose ticket came out and whose lines are now marked sent. */
  sent: { stationName: string; lines: number }[];
  /** Stations whose ticket may have come out (`timeout`): their lines are still unsent. */
  failed: { stationId: string; stationName: string; reason: PrintFailure; lineIds: string[] }[];
  /**
   * ERMO decided 2026-12-19 (#1130): a printer that is off, out of paper, open or missing never
   * stops service. These stations' lines ARE marked sent (the kitchen screen and other tablets
   * show them); the waiter is told no ticket came out so she can tell the kitchen.
   */
  unprinted: { stationId: string; stationName: string; reason: PrintFailure; lineIds: string[] }[];
  /**
   * #1649: the order is a take-out for later: its lines are marked sent but nothing printed; the
   * ticket comes out when it is time. `text` is what the person is told ("Programado: ...").
   */
  held?: { text: string };
}

export type Who = Pick<
  PosContextValue,
  'staffId' | 'deviceId' | 'folioPrefix' | 'permissions' | 'collectsAtTable'
>;

/** Taking a payment and printing the receipt are for people whose role holds `pos.pay` (#727). */
function requirePay(who: Who): void {
  if (!hasPermission(who.permissions, 'pos.pay')) {
    throw new PosError('pay_permission_missing', 'this person may not take payments');
  }
}

/** Selling (dishes, splits, bills, sending to the kitchen) is for people whose role holds `pos.sell`. */
function requireSell(who: Who): void {
  if (!hasPermission(who.permissions, 'pos.sell')) {
    throw new PosError('sell_permission_missing', 'this person may not sell');
  }
}

/**
 * The manager whose PIN allows a void or a cancel must be an active person who holds `pos.void`
 * (the sheet offers only those, but the store does not trust it: the server flags
 * `permission_missing` for a proof by anyone else, and a tablet makes no proof for it, #1036).
 */
async function requireMayVoid(db: LocalDb, staffId: string): Promise<void> {
  const [row] = await db.query(`SELECT doc FROM staff WHERE id = ?`, [staffId]);
  const person = row === undefined ? null : (JSON.parse(String(row.doc)) as PosStaff);
  if (person === null || !person.is_active || !hasPermission(person.permissions, 'pos.void')) {
    throw new PosError('approver_not_allowed', 'that person may not allow a void or a cancel');
  }
}

/** #1810: the manager whose PIN allows a change correction holds `pos.reopen` (the server's rule). */
async function requireMayReopen(db: LocalDb, staffId: string): Promise<void> {
  const [row] = await db.query(`SELECT doc FROM staff WHERE id = ?`, [staffId]);
  const person = row === undefined ? null : (JSON.parse(String(row.doc)) as PosStaff);
  if (person === null || !person.is_active || !hasPermission(person.permissions, 'pos.reopen')) {
    throw new PosError('approver_not_allowed', 'that person may not allow a change correction');
  }
}

/** Receipt jobs whose first try timed out: the drawer may already have pulsed (#727, #167). */
const drawerMaybePulsed = new Set<string>();

/**
 * #1038: lines (by order, station and line id) whose ticket came out but whose save failed.
 * The next send marks them sent without printing them again, even when other lines were added
 * or held back since.
 */
const printedNotSaved = new Map<string, RerouteTarget | null>();

/** TM-2129: whether a ticket of the order is on paper but not saved as sent yet (#1038). */
const onPaper = (orderId: string): boolean =>
  [...printedNotSaved.keys()].some((key) => key.startsWith(`${orderId}:`));

/**
 * TM-2129: the orders an "Enviar" is working on, from the tap to its last station. A reprice
 * after a pull leaves them alone: the stations still to print pick the lines of the tap by id.
 */
const sendingNow = new Map<string, number>();

async function whileSending<T>(orderId: string, run: () => Promise<T>): Promise<T> {
  sendingNow.set(orderId, (sendingNow.get(orderId) ?? 0) + 1);
  try {
    return await run();
  } finally {
    const left = (sendingNow.get(orderId) ?? 1) - 1;
    if (left > 0) sendingNow.set(orderId, left);
    else sendingNow.delete(orderId);
  }
}

/** #1725: the dishes of a station's ticket, each with only that station's part of it. */
const partsAt = <T extends OrderLine>(
  lines: readonly T[],
  stationId: string,
  stations: readonly Station[],
): T[] => lines.map((line) => partLine(line, stationId, stations));
/**
 * #1725: this station already has a ticket with this dish: its own station's, sent (as before), or
 * its part of a combo, sent (Barra's drink). A retried or copied ticket is then an addition.
 */
const sentHere = (order: Order, line: OrderLine, stationId: string): boolean =>
  (line.sent_at != null && line.station_id === stationId) ||
  (partStationsOf(line).has(stationId) && partSent(order, line, stationId));
const printedKey = (orderId: string, stationId: string, lineId: string): string =>
  `${orderId}:${stationId}:${lineId}`;

/**
 * #1261: the round id of the first "Enviar" that tried to send a line (by line id). A station
 * whose ticket timed out is confirmed, reprinted, rerouted or simply tapped again minutes later:
 * its lines still belong to the round of that first tap, so "Repetir" does not cut one tap in
 * two. A line that is already sent is never sent again, so the entry is never needed to be
 * removed (and stays if the save of a send fails); the oldest go when the map grows. Lost with
 * the page: those lines then make a round of their own.
 */
const tapRounds = new Map<string, string>();
const TAP_ROUNDS_KEPT = 2000;

/**
 * A round that no line of the order went out in does not exist yet: a tap whose every station
 * timed out left nothing behind, so the next tap takes its lines into its own round. A round
 * that exists (another station of that tap printed) is kept for the lines it left unconfirmed.
 * #1296, #1298: a tap still printing has put nothing out yet, so an overlapping second tap takes
 * the lines into its own round, all of them, whatever happens to the first tap's tickets
 * (confirmed, rerouted or sent again). The tap's own sends use the rounds as they stood at the
 * tap (the map returned here), so a ticket that prints at the first tap keeps the first tap's
 * round and a line left from an earlier round that went out keeps that round.
 */
function rememberTap(
  order: Order,
  lineIds: Iterable<string>,
  roundId: string,
): ReadonlyMap<string, string> {
  const exists = (round: string): boolean =>
    (order.lines ?? []).some((line) => line.round_id === round && line.sent_at != null);
  const atTheTap = new Map<string, string>();
  for (const lineId of lineIds) {
    const known = tapRounds.get(lineId);
    const round = known === undefined || !exists(known) ? roundId : known;
    tapRounds.set(lineId, round);
    atTheTap.set(lineId, round);
  }
  for (const oldest of tapRounds.keys()) {
    if (tapRounds.size <= TAP_ROUNDS_KEPT) break;
    tapRounds.delete(oldest);
  }
  return atTheTap;
}

/**
 * `sendLines` in the round of the tap that first tried each line, a round of its own for a line
 * no tap tried. A tap's own send passes `tap`: each line goes in the round it had at that tap
 * (#1298: whatever an overlapping tap recorded since), else in the tap's round.
 */
function sendInRound(
  order: Order,
  lineIds: readonly string[],
  stationId: string | null,
  actor: Actor,
  tap?: { roundId: string; rounds: ReadonlyMap<string, string> },
): Order {
  const roundOf = (lineId: string): string | undefined =>
    tap === undefined ? tapRounds.get(lineId) : (tap.rounds.get(lineId) ?? tap.roundId);
  return sendLines(order, lineIds, stationId, actor, roundOf);
}

/**
 * Marks lines sent whose ticket is on paper but was never saved (`printedNotSaved`). A ticket
 * that came out at another printer also gets its `print_rerouted` (#1070), only for the lines
 * this call marked.
 */
function sendPrinted(
  order: Order,
  stationId: string,
  lineIds: readonly string[],
  actor: Actor,
  tap?: { roundId: string; rounds: ReadonlyMap<string, string> },
): Order {
  const unsent = new Set((order.lines ?? []).filter((l) => l.sent_at == null).map((l) => l.id));
  // #1361: a send's own call passes its tap, so a line goes in the round it had at that tap, not
  // in whatever an overlapping tap recorded since.
  let after = sendInRound(order, lineIds, stationId, actor, tap);
  // #1148: a dish sent anyway (its first ticket failed) whose reroute is on paper but unsaved is
  // already sent: it still gets its `print_rerouted`, so it stops being owed.
  const owed = unprintedKitchenLines(order, stationId);
  const marked = new Set(
    (after.lines ?? [])
      .filter((l) => (unsent.has(l.id) || owed.has(l.id)) && l.sent_at != null && l.void == null)
      .map((l) => l.id),
  );
  const byPrinter = new Map<string, { to: RerouteTarget; ids: string[] }>();
  for (const id of lineIds) {
    const to = printedNotSaved.get(printedKey(order.id, stationId, id));
    if (to == null || !marked.has(id)) continue;
    const group = byPrinter.get(to.printerId) ?? { to, ids: [] };
    group.ids.push(id);
    byPrinter.set(to.printerId, group);
  }
  for (const { to, ids } of byPrinter.values()) after = rerouted(after, stationId, ids, to, actor);
  // An owed dish that came out again on this station's own next ticket (no other printer): its
  // copy is recorded too, so it is not owed, and not printed a third time.
  const again = lineIds.filter(
    (id) => owed.has(id) && printedNotSaved.get(printedKey(order.id, stationId, id)) === null,
  );
  if (again.length > 0) after = rerouted(after, stationId, again, undefined, actor);
  return after;
}

let chain: Promise<unknown> = Promise.resolve();

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const run = chain.then(work, work);
  chain = run.catch(() => undefined);
  return run;
}

/**
 * #1038: tickets of one station go out one after the other, in the order they were sent, but
 * outside the command chain: a printer that stalls holds its own station, not other tables.
 * Bills, receipts and shift reports share the one `cashier` lane (#1056): a device has one
 * receipt printer (`routing.ts`, `{ to: 'receipts' }`) and the lanes live in this device's own
 * memory, so several cash stations (several tablets) never wait on each other's printer.
 * TODO: #167 when a device can choose the printer of the bill and the receipt, key this lane by
 * that printer instead of 'cashier'.
 */
const stationLanes = new Map<string, Promise<unknown>>();
function inStationLane<T>(stationId: string, work: () => Promise<T>): Promise<T> {
  const run = (stationLanes.get(stationId) ?? Promise.resolve()).then(work, work);
  const tail = run.catch(() => undefined);
  stationLanes.set(stationId, tail);
  void tail.then(() => {
    if (stationLanes.get(stationId) === tail) stationLanes.delete(stationId);
  });
  return run;
}

/** Orders whose ticket is on its way to a printer: their lines are neither sent nor free. */
const printing = new Map<string, Set<Promise<void>>>();
function startPrinting(orderId: string): () => void {
  let done!: () => void;
  const gate = new Promise<void>((resolve) => {
    done = resolve;
  });
  const gates = printing.get(orderId) ?? new Set<Promise<void>>();
  gates.add(gate);
  printing.set(orderId, gates);
  return () => {
    gates.delete(gate);
    if (gates.size === 0 && printing.get(orderId) === gates) printing.delete(orderId);
    done();
  };
}

const RETRY = Symbol('retry');

/** #1038: `print_rerouted` on the order when the station's lines went to another printer `to`. */
function rerouted(
  order: Order,
  stationId: string,
  ids: string[],
  to: RerouteTarget | undefined,
  actor: Actor,
): Order {
  if (to === undefined) {
    // #1130: the copy or the confirmation covers dishes sent anyway: they are no longer owed.
    const owed = unprintedKitchenLines(order, stationId);
    const covered = ids.filter((id) => owed.has(id));
    return covered.length === 0
      ? order
      : recordKitchenReprint(order, { station_id: stationId, line_ids: covered }, actor);
  }
  return recordKitchenReroute(
    order,
    {
      station_id: stationId,
      line_ids: ids,
      printer: to.name,
      ...(to.fromName === null ? {} : { from_printer: to.fromName }),
    },
    actor,
  );
}

/**
 * One command at a time on the device, whatever fails before. A command on `orders` waits,
 * outside the chain, until a ticket on its way to the printer for one of them is settled, so
 * a dish being printed is not changed under it; other tables never wait for that.
 */
export async function serially<T>(
  work: () => Promise<T>,
  orders: readonly string[] = [],
): Promise<T> {
  if (orders.length === 0) return enqueue(work);
  const gatesOf = () => orders.flatMap((orderId) => [...(printing.get(orderId) ?? [])]);
  for (;;) {
    while (gatesOf().length > 0) await Promise.all(gatesOf());
    const outcome = await enqueue<T | typeof RETRY>(async () =>
      gatesOf().length > 0 ? RETRY : work(),
    );
    if (outcome !== RETRY) return outcome;
  }
}

/**
 * The database an order may be written to. One that lives only in memory (a second tab, a
 * browser without OPFS) would lose the sale on reload and start the folio counter again, so
 * nothing is sold on it.
 */
export async function writable(database: () => Promise<LocalDb>): Promise<LocalDb> {
  const db = await database();
  if (!db.persistent) {
    throw new PosError('not_saved', 'this window does not keep data after it closes');
  }
  return db;
}

export async function readState<T>(db: LocalDb, key: string): Promise<T | null> {
  const [row] = await db.query(`SELECT value FROM local_state WHERE key = ?`, [key]);
  return row === undefined ? null : (JSON.parse(String(row.value)) as T);
}

async function readDoc<T>(
  db: LocalDb,
  table: 'menu_item' | 'modifier_group' | 'floor_table',
  docId: string,
): Promise<T | null> {
  const [row] = await db.query(`SELECT doc FROM ${table} WHERE id = ?`, [docId]);
  return row === undefined ? null : (JSON.parse(String(row.doc)) as T);
}

/** Runs a change that may carry a manager's proof key and zeroes it whatever happens (#750). */
async function forgetting<T>(input: DishInput, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } finally {
    input.priceApproval?.keys.proofKey.fill(0);
    input.discountApproval?.keys.proofKey.fill(0);
  }
}

/**
 * #920: the manager named to allow a discount must be active and hold `pos.discount` (the screen
 * offers only those; the server flags `permission_missing` otherwise, but a tablet does not make
 * the proof). Also for a discount given again on a changed dish (TM-2117).
 */
async function requireDiscountApprover(db: LocalDb, staffId: string): Promise<void> {
  const [row] = await db.query(`SELECT doc FROM staff WHERE id = ?`, [staffId]);
  const person = row === undefined ? null : (JSON.parse(String(row.doc)) as PosStaff);
  if (person === null || !person.is_active || !hasPermission(person.permissions, 'pos.discount')) {
    throw new PosError('authorization_needed', 'that person may not allow a discount');
  }
}

async function lineInput(
  db: LocalDb,
  input: DishInput,
  actor: Actor,
): Promise<Omit<LineInput, 'merge'>> {
  const item = await readDoc<MenuItem>(db, 'menu_item', input.menuItemId);
  if (item === null) {
    throw new PosError('not_found', `dish ${input.menuItemId} is not on this device`);
  }
  const groups: ModifierGroup[] = [];
  for (const groupId of item.modifier_group_ids ?? []) {
    const group = await readDoc<ModifierGroup>(db, 'modifier_group', groupId);
    if (group !== null) groups.push(group);
  }
  // #1725: where the dish goes on this device, so an option made there is its own part.
  const stations = await readStations(db);
  const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
  const where = item.off_menu === true ? (input.stationId ?? item.station_id) : item.station_id;
  const sentTo = stations.find((s) => s.id === where)?.id ?? fallback?.id ?? null;
  // #1930: the limit above which a dish not on the menu needs a manager's PIN.
  const offMenuPinAbove =
    item.off_menu === true
      ? (await readState<Location>(db, 'location'))?.off_menu_pin_above
      : undefined;
  // #750 (proposed): the manager's proof is for the id the line will take and the instant of
  // this change, both picked here before the line is built.
  const allowed = input.priceApproval;
  let priceApproval: LineInput['priceApproval'];
  if (allowed !== undefined) {
    const lineId = uuidv7(actor.now);
    priceApproval = {
      authorizedBy: allowed.staffId,
      // #791 (proposed): the proof signs the price, so it allows that price and no other.
      authorizationProof: await provePriceAuthorization(
        allowed.keys,
        allowed.staffId,
        actor.deviceId,
        lineId,
        actor.now,
        input.unitPrice ?? 0,
      ),
      lineId,
    };
  }
  return {
    item,
    groups,
    sentTo,
    ...(priceApproval === undefined ? {} : { priceApproval }),
    ...(input.qty === undefined ? {} : { qty: input.qty }),
    ...(input.weightKg === undefined ? {} : { weightKg: input.weightKg }),
    ...(input.unitPrice === undefined ? {} : { unitPrice: input.unitPrice }),
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.stationId === undefined ? {} : { stationId: input.stationId }),
    ...(offMenuPinAbove === undefined ? {} : { offMenuPinAbove }),
    ...(input.options === undefined ? {} : { options: input.options }),
    note: input.note ?? null,
    allergy: input.allergy ?? null,
    seat: input.seat ?? null,
    ...(input.checkId == null ? {} : { checkId: input.checkId }),
  };
}

/**
 * TM-2129: the order with this tablet's unsent lines at the menu's price now (`repriceUnsent`),
 * each new version made from the line's own options, note, allergy, seat and quantity.
 */
async function repricedOnDevice(
  db: LocalDb,
  order: Order,
  deviceId: string,
  now: number,
  mayJoin?: (twin: OrderLine, line: OrderLine) => boolean,
): Promise<Repriced> {
  const mine = (order.lines ?? []).filter(
    (line) =>
      line.void == null &&
      line.superseded_by == null &&
      line.sent_at == null &&
      line.device_id === deviceId,
  );
  const unchanged: Repriced = { order, changes: [], moved: new Map() };
  if (order.status !== 'open' || mine.length === 0) return unchanged;
  // One read for the lot (every Enviar runs this): only a dish whose price or name moved has its
  // lines built again, with any line of it they may join.
  const dishIds = [...new Set(mine.map((line) => line.menu_item_id))];
  const rows = await db.query(
    `SELECT id, json_extract(doc, '$.price') AS price, json_extract(doc, '$.name') AS name,
       json_extract(doc, '$.short_name') AS short_name,
       json_extract(doc, '$.open_price') AS open_price,
       json_extract(doc, '$.off_menu') AS off_menu
     FROM menu_item WHERE id IN (${dishIds.map(() => '?').join(', ')})`,
    dishIds,
  );
  const moved = new Set(
    rows
      // #1930: a dish not on the menu keeps the name and price the waiter typed: the hidden
      // item's own are never the line's, so it is never repriced or renamed.
      .filter((row) => Number(row.off_menu ?? 0) !== 1)
      .filter((row) =>
        mine.some(
          (line) =>
            line.menu_item_id === String(row.id) &&
            line.discount == null &&
            line.price_approval == null &&
            (String(row.name) !== line.name ||
              (row.short_name == null ? null : String(row.short_name)) !==
                (line.short_name ?? null) ||
              (Number(row.open_price ?? 0) !== 1 && Number(row.price) !== line.price)),
        ),
      )
      .map((row) => String(row.id)),
  );
  if (moved.size === 0) return unchanged;
  const inputs = new Map<string, Omit<LineInput, 'merge'>>();
  for (const line of mine.filter((each) => moved.has(each.menu_item_id))) {
    const counted = line.sold_by_weight !== true && /^\d+$/.test(String(line.qty));
    const dish: DishInput = {
      menuItemId: line.menu_item_id,
      ...(counted ? { qty: Number(line.qty) } : { weightKg: String(line.qty) }),
      unitPrice: line.price, // an open price keeps what was typed; any other takes the menu's
      options: (line.modifiers ?? []).map((m) => ({ optionId: m.option_id, qty: m.qty ?? 1 })),
      note: line.note ?? null,
      allergy: line.allergy ?? null,
      seat: line.seat ?? null,
    };
    try {
      inputs.set(line.id, await lineInput(db, dish, { by: line.created_by, deviceId, now }));
    } catch (error) {
      if (!(error instanceof PosError)) throw error; // a dish this tablet no longer has
    }
  }
  const inputFor: InputFor = (line, qty) => {
    const base = inputs.get(line.id);
    if (base === undefined) return null;
    return qty === undefined ? base : { ...base, qty };
  };
  return repriceUnsent(order, inputFor, deviceId, now, mayJoin);
}

function saveOrder(order: Order, nowMs: number): SqlStatement[] {
  return [
    {
      sql: `INSERT OR REPLACE INTO pos_order (id, status, table_id, doc) VALUES (?, ?, ?, ?)`,
      // #912: no card number or CLABE in the tablet's own copy (the server masks them too).
      params: [
        order.id,
        order.status,
        order.table_id ?? null,
        JSON.stringify(redactOrderTexts(order)),
      ],
    },
    {
      sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)
            ON CONFLICT (order_id) DO UPDATE SET rev = rev + 1, refused = NULL`,
      params: [order.id, nowMs],
    },
  ];
}

/**
 * #1817: the kitchen has nothing left for this order, as Mesas reads it (`kitchenWaitOf`): every
 * dish sent to a kitchen marked Listo, or none sent there. A take-out held for later is not done.
 */
async function kitchenDone(db: LocalDb, order: Order, nowMs: number): Promise<boolean> {
  // TM-2153: `nowMs` is the actor's stamped now; the kitchen's facts are read on the server's clock
  const wait = kitchenWaitOf([order], stampedToServer(nowMs), {
    stations: await readStations(db),
    kitchen: await readKitchenStaff(db),
  });
  return wait === null || wait.state === 'ready';
}

export function createOrderCommands(
  database: () => Promise<LocalDb>,
  who: Who,
  clock: () => number = Date.now,
  printer: () => PrintDriver = currentPrintDriver,
  /** #905: asks the server for a check's one-time pay link when the pre-check prints. */
  payLink?: PayLinkCall,
  /** #1073: runs a push now (the sync engine's `syncNow`), before the link is asked for. */
  syncNow?: () => Promise<void>,
): OrderCommands {
  /**
   * #1038: dishes whose ticket came out but whose save failed are saved as sent before any
   * other change touches the order. Otherwise a dish tapped again, edited or removed would get
   * a new line id: it would print twice, or vanish with no cancellation ticket.
   */
  /**
   * #905: what the pre-check prints of pay at the table. Where it is on, the server is asked
   * for the one-time pay link of the check (the order's only check, or the one asked for); the
   * answer goes into this one ticket and is never saved. A whole bill of a split table has no
   * one check to pay, so nothing is asked.
   */
  async function payOutside(
    orderId: string,
    checkId: string | undefined,
  ): Promise<{ payUrl?: string; payUnavailable?: boolean }> {
    if (payLink === undefined) return {};
    const db = await writable(database);
    const order = await readOrder(db, orderId);
    // Only an open order at a table has a guest to scan it (the server holds no other).
    if (order?.status !== 'open' || order.table_id == null) return {};
    const settings = await readState<{ qr_pay_enabled?: boolean }>(db, 'settings');
    if (settings?.qr_pay_enabled !== true) return {};
    const inSplit = order.checks.filter((check) => check.in_split !== false);
    const target = checkId ?? (inSplit.length === 1 ? inSplit[0]?.id : undefined);
    if (target === undefined) return {};
    // #1073: a printer that says it is not ready would not print the link: none is made, so the
    // QR already on the table stays good.
    const driver = printer();
    if (driver.ready !== undefined) {
      const ready = await driver.ready().catch((): PrintOutcome => ({ ok: true }));
      if (!ready.ok) return { payUnavailable: true };
    }
    // #1073: the order goes to the server first, so the link's amount is what the table owes.
    const pushed =
      syncNow === undefined
        ? undefined
        : async (): Promise<boolean> => {
            const waiting = () =>
              db.query('SELECT 1 FROM order_pending WHERE order_id = ?', [order.id]);
            // Nothing waiting: the server has it already, and a full sync cycle would eat the wait.
            if ((await waiting()).length === 0) return true;
            await syncNow();
            return (await waiting()).length === 0;
          };
    const answer = await requestPayLink(payLink, order.id, target, undefined, pushed);
    if (answer.kind === 'link') return { payUrl: answer.url };
    return answer.kind === 'unavailable' ? { payUnavailable: true } : {};
  }

  async function settlePrinted(db: LocalDb, orderId: string): Promise<void> {
    const prefix = `${orderId}:`;
    const keys = [...printedNotSaved.keys()].filter((key) => key.startsWith(prefix));
    if (keys.length === 0) return;
    let order = await readOrder(db, orderId);
    if (order !== null) {
      const now = clock();
      const actor = { by: who.staffId, deviceId: who.deviceId, now };
      const byStation = new Map<string, string[]>();
      for (const key of keys) {
        const [, stationId = '', lineId = ''] = key.split(':');
        byStation.set(stationId, [...(byStation.get(stationId) ?? []), lineId]);
      }
      const before = order;
      for (const [stationId, lineIds] of byStation) {
        order = sendPrinted(order, stationId, lineIds, actor);
      }
      if (order !== before) {
        await db.batch(saveOrder(order, now));
        notifyWrite();
      }
    }
    for (const key of keys) printedNotSaved.delete(key);
  }

  /** A change to an order that exists. */
  function onOrder(
    orderId: string,
    apply: (order: Order, actor: Actor, db: LocalDb) => Promise<Order> | Order,
    /** False only for a reopen: a paid check must stay open until a person closes it again. */
    settle = true,
  ): Promise<Order> {
    return serially(async () => {
      const db = await writable(database);
      await settlePrinted(db, orderId);
      const before = await readOrder(db, orderId);
      if (before === null)
        throw new PosError('not_found', `order ${orderId} is not on this device`);
      const now = clock();
      const actor = { by: who.staffId, deviceId: who.deviceId, now };
      // Whatever the change, an order left with every check paid and nothing due closes: a dish
      // nobody sent taken off after a part payment would otherwise keep the table taken.
      const changed = await apply(before, actor, db);
      const after = settle ? closeIfPaid(changed, actor) : changed;
      if (after === before) return before;
      await db.batch(saveOrder(after, now));
      notifyWrite();
      return after;
    }, [orderId]);
  }

  /**
   * A ticket that did not come out goes on the order's trail as `print_failed` (contract 5.6).
   * A tablet with no printer at all (`no_printer`) tried nothing, so it records nothing.
   */
  async function recordFailure(
    db: LocalDb,
    orderId: string,
    ticket: Parameters<typeof recordPrintFailed>[1],
    reason: PrintFailure,
    fallback: Order,
  ): Promise<void> {
    if (reason === 'no_printer') return;
    const current = (await readOrder(db, orderId)) ?? fallback;
    const now = clock();
    await db.batch(
      saveOrder(
        recordPrintFailed(current, ticket, reason, {
          by: who.staffId,
          deviceId: who.deviceId,
          now,
        }),
        now,
      ),
    );
    notifyWrite();
  }

  /**
   * #1038: one ticket, outside the command chain. `plan` runs in the chain (after any ticket on
   * its way for the same order) and builds the job, or answers null when there is nothing to
   * print; the driver is called in the lane of the job's station, so a printer that stalls holds
   * its own paper and not other tables; `finish` runs in the chain again to save what happened.
   * Other commands on this order wait from `plan` until `finish` is done.
   */
  async function printOutside<K, R>(
    orderId: string,
    plan: () => Promise<{ job: PrintJob; keep: K } | null>,
    finish: (keep: K, outcome: PrintOutcome) => Promise<R>,
  ): Promise<R | null> {
    let release: () => void = () => undefined;
    const planned = await serially(async () => {
      const made = await plan();
      if (made !== null) release = startPrinting(orderId);
      return made;
    }, [orderId]);
    if (planned === null) return null;
    try {
      // The lane keeps the order in which tickets of one station were asked for: it is entered
      // before the driver is called, and left when the driver answers.
      const outcome = await inStationLane(planned.job.stationId, () =>
        printer().print(planned.job),
      );
      // No `orders` here: this order's own gate is still up until `release`.
      return await serially(() => finish(planned.keep, outcome));
    } finally {
      release();
    }
  }

  /**
   * #1649: the ticket of a held send, printed outside the command chain; shared by the person's
   * command and the device's own entry.
   */
  function printHeld(orderId: string, eventId: string): Promise<PrintOutcome | null> {
    return printOutside(
      orderId,
      async () => {
        const db = await writable(database);
        const order = await readOrder(db, orderId);
        const context = await readTicketContext(db);
        const stations = await readStations(db);
        if (order === null || context === null || !readOwed().has(eventId)) return null;
        // Still held (a sync moved its time later): it stays owed for its fire time.
        if (heldFromKitchen(order, stampedToServer(clock()))) return null;
        const event = (order.events ?? []).find(
          (e) => e.id === eventId && e.kind === 'sent' && e.device_id === who.deviceId,
        );
        if (event === undefined) return null;
        // Off the list before the ticket: a reload or a crash never prints it twice.
        removeOwed(eventId);
        if (order.status === 'cancelled') return null;
        const named = event.data?.station_id;
        const station = stations.find((s) => s.id === named);
        const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
        const target = station ?? fallback;
        if (target === undefined) return null;
        // TM-2126: only what this send drew: a dish another tablet sent earlier is its ticket.
        // TODO: #2136 that tablet prints it; if it is off at the fire time, no slip prints.
        const ids = new Set(ticketLines(order, (e) => stationOf(e, stations)).get(event.id) ?? []);
        // #1673: a dish remade once the hold ended (another tablet's "Mandar ya", or the fire time
        // before this tablet woke) went out on its REHACER, which replaces this ticket's dish.
        // TODO: #1652 also leave out dishes a counted "Listo"/"Lista para servir" names, and read remakes through `replacementsOf`.
        const remade = new Set(
          (order.events ?? [])
            .filter((e) => e.kind === 'line_remade')
            .map((e) => e.data?.line_id)
            .filter((lineId): lineId is string => typeof lineId === 'string'),
        );
        const lines = (order.lines ?? []).filter(
          (line) =>
            ids.has(line.id) &&
            line.void == null &&
            line.superseded_by == null &&
            !remade.has(line.id),
        );
        if (lines.length === 0) return null;
        return {
          job: {
            id: `${orderId}:${target.id}:held:${eventId}`,
            stationId: target.id,
            stationName: target.name,
            ticket: kitchenTicket({
              order,
              station: target,
              lines: partsAt(lines, target.id, stations),
              addition: false,
              sentAt: new Date(clock()).toISOString(),
              context,
              pickupClock: pickupClock(order, context.location.timezone),
            }),
          },
          keep: null,
        };
      },
      (_keep, outcome) => Promise.resolve(outcome),
    );
  }

  /** `printOutside` for a plan that always has a ticket (it throws when there is none to print). */
  async function printOne<K, R>(
    orderId: string,
    plan: () => Promise<{ job: PrintJob; keep: K }>,
    finish: (keep: K, outcome: PrintOutcome) => Promise<R>,
  ): Promise<R> {
    const done = await printOutside(orderId, plan, finish);
    if (done === null) throw new PosError('not_found', `nothing to print for order ${orderId}`);
    return done;
  }

  /** The stations that have a cancellation (or its copy) to print, in the order they are listed. */
  function voidedByStation(
    order: Order,
    stations: readonly Station[],
    lineIds: readonly string[] | null,
    copyOf: string | null,
  ): Map<string, NonNullable<Order['lines']>> {
    const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
    const cancelled = (order.lines ?? []).filter(
      (l) =>
        l.void != null &&
        l.sent_at != null &&
        l.void.reason_code !== 'not_sent' &&
        // #1831: a change of extras cancels nothing; its own ticket says what changed.
        changeOf(order, l) === undefined,
    );
    const wanted = lineIds === null ? cancelled : cancelled.filter((l) => lineIds.includes(l.id));
    const byStation = new Map<string, typeof cancelled>();
    for (const line of wanted) {
      // #1725: every station that got a part of it (a combo's drink at Barra) hears it was
      // cancelled, with only its part.
      for (const key of lineStationsOf(line, stations, fallback?.id ?? null)) {
        if (copyOf !== null && key !== copyOf) continue;
        if (!partSent(order, line, key)) continue;
        // #1302: the cancellation says how many were voided, not the whole line it left.
        const taken = {
          ...partLine(line, key, stations),
          qty: voidedQty(order, line) as typeof line.qty,
        };
        byStation.set(key, [...(byStation.get(key) ?? []), taken]);
      }
    }
    return byStation;
  }

  /**
   * #1036: the cancellation ticket of voided dishes the kitchen had, one per station. A dish
   * with no station goes where "enviar" sent it (the first kitchen station). With `station`
   * only that station's last cancellation prints, marked as a copy and recorded `reprinted`.
   * A failure is `print_failed` on the order and never undoes a void. Returns each station's
   * outcome; a tablet with no printer (`no_printer`) records nothing. Each station's ticket is
   * read at its own turn and printed outside the command chain (#1038).
   */
  async function printVoided(
    orderId: string,
    lineIds: readonly string[] | null,
    copyOf: string | null,
  ): Promise<{ stationId: string; outcome: PrintOutcome }[]> {
    const stationIds = await serially(async () => {
      const db = await writable(database);
      const order = await readOrder(db, orderId);
      if (order === null) throw new PosError('not_found', `order ${orderId} is not on this device`);
      const stations = await readStations(db);
      if (stations.length === 0 || (await readTicketContext(db)) === null) return [];
      return [...voidedByStation(order, stations, lineIds, copyOf).keys()];
    }, [orderId]);
    const results: { stationId: string; outcome: PrintOutcome }[] = [];
    for (const stationId of stationIds) {
      const done = await printOutside(
        orderId,
        async () => {
          const db = await writable(database);
          const order = await readOrder(db, orderId);
          const stations = await readStations(db);
          const context = await readTicketContext(db);
          const station = stations.find((s) => s.id === stationId);
          const all =
            order === null
              ? undefined
              : voidedByStation(order, stations, lineIds, copyOf).get(stationId);
          if (order === null || context === null || station === undefined || all === undefined) {
            return null;
          }
          // A copy is of the station's last cancellation: the dishes voided at its latest instant.
          const last = all.reduce((a, l) => (l.void && l.void.at > a ? l.void.at : a), '');
          const lines = copyOf === null ? all : all.filter((l) => l.void?.at === last);
          const ids = lines.map((l) => l.id);
          const copies = (order.events ?? []).filter(
            (e) =>
              e.kind === 'reprinted' && e.data?.station_id === stationId && e.data.void === true,
          ).length;
          return {
            job: {
              id: `${orderId}:${stationId}:void:${ids.join(',')}${copyOf === null ? '' : `:copy:${String(copies)}`}`,
              stationId,
              stationName: station.name,
              ticket: {
                ...kitchenTicket({
                  order,
                  station,
                  lines: [],
                  voided: lines,
                  sentAt: last,
                  context,
                }),
                ...(copyOf === null ? {} : { copy: true }),
              },
            },
            keep: { order, ids },
          };
        },
        async ({ order, ids }, outcome) => {
          const db = await writable(database);
          if (!outcome.ok) {
            await recordFailure(
              db,
              orderId,
              { ticket: 'kitchen', station_id: stationId, line_ids: ids },
              outcome.reason,
              order,
            );
          } else if (copyOf !== null) {
            const current = (await readOrder(db, orderId)) ?? order;
            const now = clock();
            await db.batch(
              saveOrder(
                recordKitchenReprint(
                  current,
                  { station_id: stationId, line_ids: ids, void: true },
                  { by: who.staffId, deviceId: who.deviceId, now },
                ),
                now,
              ),
            );
            notifyWrite();
          }
          return outcome;
        },
      );
      if (done !== null) results.push({ stationId, outcome: done });
    }
    return results;
  }

  // TODO: #1041 the back-office void trail (who voided or cancelled what, who allowed it) is an
  // ERP screen with no owner; it reads the lines' `void` and the `cancelled` events written here.
  /**
   * #1597: the REHACER ticket of one remake, at the station its event names, through the same
   * print path as "Enviar" (`kitchenTicket`, so the dish's modifiers, note and allergy print as
   * on its first ticket). A failure is `print_failed` naming the remake; a tablet with no printer
   * or no station answers null and records nothing.
   */
  // TODO: #1608 "Reimprimir rehacer" for a REHACER ticket that did not come out.
  async function printRemake(orderId: string, eventId: string): Promise<PrintOutcome | null> {
    return printOutside(
      orderId,
      async () => {
        const db = await writable(database);
        const order = await readOrder(db, orderId);
        const context = await readTicketContext(db);
        const stations = await readStations(db);
        const event = order?.events?.find((e) => e.id === eventId);
        const line = order?.lines?.find((l) => l.id === event?.data?.line_id);
        const station = stations.find((s) => s.id === event?.data?.station_id);
        if (!order || !context || !event || !line || !station) return null;
        const reason = event.reason_code ?? null;
        // #1673: what this tablet knows now: the dish's ticket was still open, so this replaces it.
        const kitchen = await readKitchenStaff(db);
        const replaces = replacementsAt(order, kitchen, stations, clock()).replacing.has(eventId);
        return {
          job: {
            id: `${orderId}:${station.id}:remake:${eventId}`,
            stationId: station.id,
            stationName: station.name,
            ticket: kitchenTicket({
              order,
              station,
              // #1725: remaking a combo's drink prints only the drink, at Barra.
              lines: partsAt([line], station.id, stations),
              remake: {
                change: event.note ?? null,
                reason: reason === null ? null : paper.kitchen.remakeReasonOf(reason),
                by: context.staff[event.by] ?? null,
                ...(replaces ? { replaces } : {}),
              },
              sentAt: event.at,
              context,
            }),
          },
          keep: { order, stationId: station.id },
        };
      },
      async ({ order, stationId }, outcome) => {
        if (!outcome.ok) {
          const ticket = {
            ticket: 'kitchen' as const,
            station_id: stationId,
            line_ids: [],
            remake_id: eventId,
          };
          await recordFailure(await writable(database), orderId, ticket, outcome.reason, order);
        }
        return outcome;
      },
    );
  }

  /**
   * #1811: the ticket of a dish "Pasar a…" moved, at the station it is at now, through the same
   * print path as "Enviar" (`kitchenTicket`: its options, note and allergy as on its first ticket),
   * dated when it was first sent and opening with "PASÓ DE COCINA". Only while that move is still
   * where the dish stands (a "Deshacer" or a later move prints nothing for it). A failure is
   * `print_failed` naming the move (`move_id`), never its lines, so Enviar owes nothing; a tablet
   * with no printer or no station answers null and records nothing.
   */
  // TODO: #1819 "Reimprimir" and a cancellation ticket of a moved dish at the station it is at.
  async function printMove(orderId: string, eventId: string): Promise<PrintOutcome | null> {
    return printOutside(
      orderId,
      async () => {
        const db = await writable(database);
        const order = await readOrder(db, orderId);
        const context = await readTicketContext(db);
        const stations = await readStations(db);
        if (order === null || context === null || order.status === 'cancelled') return null;
        const kitchen = await readKitchenStaff(db);
        const event = order.events?.find((e) => e.id === eventId && e.kind === 'kitchen_moved');
        const lineId = event?.data?.line_id;
        const move = typeof lineId === 'string' ? movesOf(order, kitchen).get(lineId) : undefined;
        const line = order.lines?.find((l) => l.id === lineId);
        if (move?.eventId !== eventId || line?.sent_at == null || line.void != null) return null;
        // A station this tablet does not have (archived, unknown): the screen that shows the dish.
        const shownAt = moveStationOf(move, stations);
        const station = stations.find((s) => s.id === shownAt);
        if (station === undefined) return null;
        const from = stations.find((s) => s.id === move.fromStationId)?.name ?? '';
        return {
          job: {
            id: `${orderId}:${station.id}:moved:${eventId}`,
            stationId: station.id,
            stationName: station.name,
            ticket: kitchenTicket({
              order,
              station,
              lines: [line],
              movedFrom: from,
              sentAt: line.sent_at,
              context,
            }),
          },
          keep: { order, stationId: station.id },
        };
      },
      async ({ order, stationId }, outcome) => {
        if (!outcome.ok) {
          const ticket = {
            ticket: 'kitchen' as const,
            station_id: stationId,
            line_ids: [],
            move_id: eventId,
          };
          await recordFailure(await writable(database), orderId, ticket, outcome.reason, order);
        }
        return outcome;
      },
    );
  }

  /**
   * #1831: the ticket of a change of extras on a dish the kitchen had not made yet, at each station
   * whose part of the dish changed: the dish as it is now, under REHACER and "REEMPLAZA al
   * anterior", with "CAMBIO: SIN AGUACATE" (the paper twin of Cocina's mark on the dish's open
   * ticket). A failure is `print_failed` naming the new line; nothing else is recorded.
   */
  async function printChange(
    orderId: string,
    lineId: string,
    change: string,
  ): Promise<PrintOutcome | null> {
    const stationIds = await serially(async () => {
      const db = await writable(database);
      const order = await readOrder(db, orderId);
      const line = order?.lines?.find((l) => l.id === lineId);
      const stations = await readStations(db);
      const before = order === null || line === undefined ? undefined : changedFrom(order, line);
      if (line === undefined || before === undefined || stations.length === 0) return [];
      const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
      return lineStationsOf(line, stations, fallback?.id ?? null).filter(
        (key) => changeWords(partLine(before, key, stations), partLine(line, key, stations)) !== '',
      );
    }, [orderId]);
    let last: PrintOutcome | null = null;
    for (const stationId of stationIds) {
      const outcome = await printOutside(
        orderId,
        async () => {
          const db = await writable(database);
          const order = await readOrder(db, orderId);
          const context = await readTicketContext(db);
          const stations = await readStations(db);
          const line = order?.lines?.find((l) => l.id === lineId);
          const station = stations.find((s) => s.id === stationId);
          const before = order && line ? changedFrom(order, line) : undefined;
          if (!order || !context || !line || !station || !before) return null;
          const [part] = partsAt([line], station.id, stations);
          const words =
            part === undefined ? change : changeWords(partLine(before, station.id, stations), part);
          return {
            job: {
              id: `${orderId}:${station.id}:change:${lineId}`,
              stationId: station.id,
              stationName: station.name,
              ticket: kitchenTicket({
                order,
                station,
                lines: partsAt([line], station.id, stations),
                remake: {
                  change: words,
                  reason: null,
                  by: context.staff[line.created_by] ?? null,
                  replaces: true,
                },
                sentAt: line.created_at,
                context,
              }),
            },
            keep: { order },
          };
        },
        async ({ order }, result) => {
          if (!result.ok) {
            const ticket = {
              ticket: 'kitchen' as const,
              station_id: stationId,
              line_ids: [lineId],
            };
            await recordFailure(await writable(database), orderId, ticket, result.reason, order);
          }
          return result;
        },
      );
      if (outcome !== null && (last === null || last.ok)) last = outcome;
    }
    return last;
  }

  /** Prints after a void was saved; whatever goes wrong here, the void stands. */
  async function printVoidsQuietly(orderId: string, lineIds: readonly string[]): Promise<void> {
    try {
      await printVoided(orderId, lineIds, null);
    } catch {
      // The void is saved and the order says nothing came out only when the driver said so.
    }
  }

  /**
   * #168: a void a manager allowed with their PIN, and (TM-2330, `markOut`) the dish's sold-out
   * mark from the same typing: a second proof, subject `item_sold_out`, made only once the void
   * stands. Every key is zeroed whatever happens.
   */
  async function voidByPin(
    orderId: string,
    lineId: string,
    input: VoidDishInput,
    authorizer: NonNullable<VoidDishInput['authorizer']>,
    markOut: boolean,
  ): Promise<{ order: Order; marked: boolean }> {
    const { staffId, keys } = authorizer;
    let markKeys: PinKeys | null = null;
    try {
      markKeys = markOut ? keyForMark(keys) : null;
      let voidAt = 0;
      const done = await onOrder(orderId, async (order, actor, db) => {
        await requireMayVoid(db, staffId);
        // Validated first (no proof is made for a void that will be refused).
        voidLine(
          order,
          lineId,
          { ...input, authorizedBy: staffId, authorizationProof: 'checking' },
          actor,
        );
        const proof = await proveAuthorization(
          keys,
          staffId,
          actor.deviceId,
          'void',
          lineId,
          actor.now,
        );
        voidAt = actor.now;
        return voidLine(
          order,
          lineId,
          { ...input, authorizedBy: staffId, authorizationProof: proof },
          actor,
        );
      });
      const db = await writable(database);
      const marked =
        markKeys !== null &&
        (await markOutWithVoid(
          db,
          done,
          lineId,
          who.deviceId,
          { staffId, keys: markKeys },
          voidAt,
        ));
      await printVoidsQuietly(orderId, [lineId]);
      return { order: (await readOrder(db, orderId)) ?? done, marked };
    } finally {
      keys.proofKey.fill(0);
      markKeys?.proofKey.fill(0);
    }
  }

  /**
   * The bill of an open order or the receipt of a closed one, through the print driver. The
   * order is saved with its `precheck_printed` / `receipt_printed` / `reprinted` event when the
   * paper came out, and with `print_failed` when it did not; a printer that fails changes
   * nothing else, least of all a close. `copy` (a reprint from the floor) never opens the drawer.
   */
  async function printDocument(
    orderId: string,
    document: 'bill' | 'receipt',
    copy = false,
    checkId?: string,
  ): Promise<PrintOutcome> {
    // Asked before the command chain, never inside it: a server that does not answer holds this
    // one paper for up to the wait, and no other table's command.
    const pay = document === 'bill' ? await payOutside(orderId, checkId) : {};
    return printOne(
      orderId,
      async () => {
        const db = await writable(database);
        const first = await readOrder(db, orderId);
        if (first === null)
          throw new PosError('not_found', `order ${orderId} is not on this device`);
        if (document === 'bill') {
          if (first.status !== 'open') {
            throw new PosError('order_not_open', `order ${first.folio} is ${first.status}`);
          }
          if (
            checkId !== undefined &&
            !first.checks.some((check) => check.id === checkId && check.in_split !== false)
          ) {
            throw new PosError('check_not_found', `check ${checkId} is not in the order`);
          }
        } else {
          requirePay(who);
          requireClosed(first);
        }
        const context = await readTicketContext(db);
        if (context === null)
          throw new PosError('device_not_ready', 'the device has no snapshot yet');
        const printedAt = new Date(clock()).toISOString();
        // The same document of the same order is the same job: a driver that printed it and
        // answered late can tell a retry from a new one.
        // A copy is its own job (":copy"), even when the receipt it copies never printed, so a
        // driver that skips ids it already saw (#167) cannot skip it; and never opens the drawer.
        // A bill with a pay link is a new paper every time it is asked for: each ask makes a new
        // link that ends the one a timed-out attempt may have printed, so a driver that skips ids it
        // already printed must not skip it (#905). The suffix is the clock, never part of the link.
        const linkMark = pay.payUrl === undefined ? '' : `:qr${String(clock())}`;
        const jobId = `${orderId}:${document}${checkId === undefined ? '' : `:${checkId}`}${copy ? ':copy' : ''}${linkMark}:${String(
          (first.events ?? []).filter((e) =>
            document === 'bill'
              ? e.kind === 'precheck_printed'
              : e.kind === 'receipt_printed' || e.kind === 'reprinted',
          ).length,
        )}`;
        // The drawer opens once, with the first receipt: a retry or a copy never opens it again.
        // It opens only on the tablet that took the cash: that is the drawer holding it (#727).
        const firstCopy = !(first.events ?? []).some((event) => event.kind === 'receipt_printed');
        const hadCash =
          firstCopy &&
          (first.payments ?? []).some(
            // a waiter's cash at the table goes to her pocket, not the drawer (#1449)
            (p) =>
              p.method === 'cash' &&
              p.reversal == null &&
              p.device_id === who.deviceId &&
              !atTable(p),
          );
        // A printer that timed out may have pulsed the drawer: the retry prints without it.
        // TODO: #803 the native driver must also skip a job id it already printed (#167).
        const openDrawer = hadCash && !copy && !drawerMaybePulsed.has(jobId);
        const ticket =
          document === 'bill'
            ? billTicket({
                order: first,
                printedAt,
                context,
                ...(checkId === undefined ? {} : { checkId }),
                ...pay,
              })
            : // #1787: after a dish refund the receipt says what was given back, as the screen does
              receiptTicket({
                order: first,
                printedAt,
                context,
                openDrawer,
                refunds: billNow(first),
              });
        const job: PrintJob = {
          id: jobId,
          stationId: 'cashier',
          stationName: 'Caja',
          document,
          ticket,
        };
        return { job, keep: { first, jobId, openDrawer } };
      },
      async ({ first, jobId, openDrawer }, outcome) => {
        const db = await writable(database);
        if (openDrawer) {
          if (!outcome.ok && outcome.reason === 'timeout') drawerMaybePulsed.add(jobId);
          else drawerMaybePulsed.delete(jobId);
        }
        if (!outcome.ok) {
          await recordFailure(
            db,
            orderId,
            { ticket: document === 'bill' ? 'precheck' : 'receipt' },
            outcome.reason,
            first,
          );
          return outcome;
        }
        // Read again: the order may have moved while the printer worked.
        const current = (await readOrder(db, orderId)) ?? first;
        const now = clock();
        await db.batch(
          saveOrder(
            recordPrint(
              current,
              document,
              { by: who.staffId, deviceId: who.deviceId, now },
              checkId,
              // TM-2303: the paper shows the order as it was when it was printed.
              first.totals.total,
            ),
            now,
          ),
        );
        notifyWrite();
        return { ok: true };
      },
    );
  }

  /** "Listo" on a Cocina ticket (TM-1441): for people who hold `pos.kitchen`, a cook included. */
  async function kitchening<T>(run: () => Promise<T>): Promise<T> {
    if (!hasPermission(who.permissions, 'pos.kitchen')) {
      throw new PosError('kitchen_permission_missing', 'this person may not use the Cocina screen');
    }
    return run();
  }

  /** Refuses (as a rejected promise) before anything is read or saved. */
  async function selling<T>(run: () => Promise<T>): Promise<T> {
    requireSell(who);
    return run();
  }

  /**
   * TM-2117 (proposed, recommended default): Cambiar moved the price of a dish with a discount
   * (`replaceLine` refused it as `line_discounted`). The same kind, value and reason go on the new
   * line, given by this person: allowed by the manager whose PIN is in `discountApproval` (or the
   * price approval's, one PIN for both), with one proof for the new line's id and birth; or on
   * the person's own name when they hold `pos.discount`. Otherwise still refused.
   */
  async function discountGivenAgain(
    db: LocalDb,
    order: Order,
    lineId: string,
    asked: Omit<LineInput, 'merge'>,
    input: DishInput,
    actor: Actor,
  ): Promise<Order> {
    const fixed = { ...asked, lineId: asked.priceApproval?.lineId ?? uuidv7(actor.now) };
    // `replaceDish` copied the price approval's key here when no other PIN was typed.
    const allowed = input.discountApproval;
    if (allowed === undefined) {
      if (!hasPermission(who.permissions, 'pos.discount')) {
        throw new PosError('line_discounted', 'the new price needs a manager PIN for the discount');
      }
      return replaceLine(order, lineId, fixed, actor, {
        authorizedBy: null,
        authorizationProof: null,
      });
    }
    await requireDiscountApprover(db, allowed.staffId);
    // Validated first (no proof is made for a change that will be refused), then the one proof
    // of exactly the discount the new line will carry, at its birth.
    const checking = { authorizedBy: allowed.staffId, authorizationProof: 'checking' };
    const draft = replaceLine(order, lineId, fixed, actor, checking);
    const given = draft.lines?.find((line) => line.id === fixed.lineId)?.discount;
    if (given == null) throw new PosError('invalid', 'the discount to prove was not made');
    const proof = await proveDiscountAuthorization(
      allowed.keys,
      allowed.staffId,
      actor.deviceId,
      'line_discount',
      fixed.lineId,
      Date.parse(given.at),
      discountSignedOf(given),
    );
    return replaceLine(order, lineId, fixed, actor, {
      authorizedBy: allowed.staffId,
      authorizationProof: proof,
    });
  }

  /**
   * A discount or courtesy (#169, proposed). A person who holds `pos.discount` gives it on
   * their own name; anyone else passes a manager's PIN, which makes the one proof of this line
   * (or order) and instant and is zeroed whatever happens. With neither it is refused here;
   * the server never refuses one, it flags `permission_missing`.
   */
  async function discounting(
    input: DiscountCommandInput,
    thing: 'line_discount' | 'order_discount',
    subjectOf: (order: Order) => string,
    orderId: string,
    apply: (order: Order, asked: DiscountInput, actor: Actor) => Order,
  ): Promise<Order> {
    const { authorizer, ...base } = input;
    try {
      requireSell(who);
      return await onOrder(orderId, async (order, actor, db) => {
        if (authorizer === undefined) {
          if (!hasPermission(who.permissions, 'pos.discount')) {
            throw new PosError(
              'authorization_needed',
              'a discount needs a person who may give it, or a manager PIN',
            );
          }
          return apply(order, base, actor);
        }
        await requireDiscountApprover(db, authorizer.staffId);
        const asked = { ...base, authorizedBy: authorizer.staffId };
        // Validated first (no proof is made for a discount that will be refused).
        const checked = apply(order, { ...asked, authorizationProof: 'checking' }, actor);
        const subject = subjectOf(order);
        // The proof signs the instant the discount will carry: newer than the clock of the
        // discount it replaces, so it can differ from this tablet's clock.
        const given =
          thing === 'order_discount'
            ? checked.discount
            : checked.lines?.find((line) => line.id === subject)?.discount;
        if (given === undefined || given === null) {
          throw new PosError('invalid', 'the discount to prove was not made');
        }
        // #847, #920: the proof signs the kind, value, reason and note too, so it allows this
        // discount and no other; #1744: a courtesy on some units signs how many.
        const signed = discountSignedOf(given);
        const proof = await proveDiscountAuthorization(
          authorizer.keys,
          authorizer.staffId,
          actor.deviceId,
          thing,
          subject,
          Date.parse(given.at),
          signed,
        );
        return apply(order, { ...asked, authorizationProof: proof }, actor);
      });
    } finally {
      authorizer?.keys.proofKey.fill(0);
    }
  }

  /**
   * TM-2277 (waiter loop r155): one Descuento for several dishes. Each dish goes through
   * `discountLine` as one dish does (a dish with a discount gets it replaced; never below $0.00;
   * never past what a check already paid), and with a manager's PIN each gets its own proof,
   * signed with a copy of the one PIN's key; the key itself is zeroed whatever happens. A dish
   * that is already a courtesy, or that `discountLine` refuses, is skipped and said.
   */
  async function discountingLines(
    orderId: string,
    lineIds: readonly string[],
    input: DiscountCommandInput,
  ): Promise<DiscountLinesResult> {
    const { authorizer, ...base } = input;
    const ids = [...new Set(lineIds)];
    let skipped: { lineId: string; code: string }[] = [];
    try {
      requireSell(who);
      // "¿Cuántos?" is for one dish; a group of dishes is for the whole bill's percent.
      if (base.qty !== undefined || base.scope != null || base.kind === 'amount') {
        throw new PosError('discount_invalid', 'several dishes take a percent or a courtesy');
      }
      if (ids.length === 0) throw new PosError('not_found', 'no dish to discount');
      const order = await onOrder(orderId, async (order, actor, db) => {
        skipped = [];
        if (authorizer === undefined) {
          if (!hasPermission(who.permissions, 'pos.discount')) {
            throw new PosError(
              'authorization_needed',
              'a discount needs a person who may give it, or a manager PIN',
            );
          }
        } else {
          await requireDiscountApprover(db, authorizer.staffId);
        }
        let now = order;
        let first: PosError | null = null;
        for (const lineId of ids) {
          const line = now.lines?.find((each) => each.id === lineId);
          if (line?.discount?.kind === 'courtesy') {
            skipped.push({ lineId, code: 'courtesy_kept' });
            first ??= new PosError('courtesy_kept', `"${line.name}" is already a courtesy`);
            continue;
          }
          try {
            if (authorizer === undefined) {
              now = discountLine(now, lineId, base, actor);
              continue;
            }
            const asked = { ...base, authorizedBy: authorizer.staffId };
            // Validated first (no proof is made for a discount that will be refused).
            const checked = discountLine(
              now,
              lineId,
              { ...asked, authorizationProof: 'checking' },
              actor,
            );
            const given = checked.lines?.find((each) => each.id === lineId)?.discount;
            if (given == null) throw new PosError('invalid', 'the discount to prove was not made');
            const proof = await proveDiscountAuthorization(
              { proofKey: authorizer.keys.proofKey.slice() },
              authorizer.staffId,
              actor.deviceId,
              'line_discount',
              lineId,
              Date.parse(given.at),
              discountSignedOf(given),
            );
            now = discountLine(now, lineId, { ...asked, authorizationProof: proof }, actor);
          } catch (error) {
            if (!(error instanceof PosError)) throw error;
            skipped.push({ lineId, code: error.code });
            first ??= error;
          }
        }
        // Nothing could take it: the refusal itself, in words, and nothing is saved.
        if (skipped.length === ids.length && first !== null) throw first;
        return now;
      });
      return { order, skipped };
    } finally {
      authorizer?.keys.proofKey.fill(0);
    }
  }

  return {
    addDish: (target, input, options) =>
      forgetting(input, () => {
        requireSell(who);
        const merge = options?.merge === true;
        if (target.orderId !== null) {
          return onOrder(target.orderId, async (order, actor, db) =>
            addLine(order, { ...(await lineInput(db, input, actor)), merge }, actor),
          );
        }
        return serially(async () => {
          const db = await writable(database);
          const now = clock();
          const actor: Actor = { by: who.staffId, deviceId: who.deviceId, now };
          // Taps that came together on a free table: the second finds the first one's order.
          const [open] =
            target.tableId === null
              ? []
              : await db.query(`SELECT id FROM pos_order WHERE status = 'open' AND table_id = ?`, [
                  target.tableId,
                ]);
          if (open !== undefined) {
            await settlePrinted(db, String(open.id));
            const before = await readOrder(db, String(open.id));
            if (before !== null) {
              // The waiter's guests are not lost: they go onto the joined order if it has none
              // (a different count on an order that has one is the other tablet's, and stays).
              const joined =
                before.guests == null && target.guests != null
                  ? saved(before, instantOf(now), {
                      guests: target.guests,
                      changed_at: {
                        ...before.changed_at,
                        // Contract section 5: at least 1 ms after the clock it replaces, whatever
                        // this device's clock says.
                        guests: instantOf(
                          Math.max(now, Date.parse(before.changed_at?.guests ?? '') + 1 || now),
                        ),
                      },
                    })
                  : before;
              // #1883: so is the table note, when the order has none.
              const noted =
                target.note != null && (joined.note?.trim() ?? '') === ''
                  ? setTableNote(joined, target.note, actor)
                  : joined;
              const after = addLine(
                noted,
                { ...(await lineInput(db, input, actor)), merge },
                actor,
              );
              await db.batch(saveOrder(after, now));
              notifyWrite();
              return after;
            }
          }
          const location = await readState<Location>(db, 'location');
          if (location === null) {
            throw new PosError(
              'device_not_ready',
              'the device has no snapshot yet: nothing to sell from',
            );
          }
          const table =
            target.tableId === null
              ? null
              : await readDoc<Table>(db, 'floor_table', target.tableId);
          if (target.tableId !== null && table === null) {
            throw new PosError('not_found', `table ${target.tableId} is not on this device`);
          }
          const [counter] = await db.query(`SELECT value FROM folio_counter WHERE id = 1`);
          const next = Number(counter?.value ?? 0) + 1;
          const folio = `${who.folioPrefix}-${String(next).padStart(4, '0')}`;
          const empty = openOrder(
            {
              location,
              folio,
              table: table === null ? null : { id: table.id, label: table.label },
              ...(target.channel === undefined ? {} : { channel: target.channel }),
              guests: table === null ? null : (target.guests ?? null),
              name: table === null ? (target.name ?? null) : null,
              addOnOf: table === null ? (target.addOnOf ?? null) : null,
              note: table === null ? null : (target.note ?? null),
            },
            actor,
          );
          const order = addLine(empty, { ...(await lineInput(db, input, actor)), merge }, actor);
          await db.batch([
            {
              sql: `INSERT INTO folio_counter (id, value) VALUES (1, ?)
                  ON CONFLICT (id) DO UPDATE SET value = excluded.value`,
              params: [next],
            },
            ...saveOrder(order, now),
          ]);
          notifyWrite();
          return order;
        });
      }),

    replaceDish: (orderId, lineId, input) => {
      // One PIN for both (TM-2117): the price proof zeroes its key, so the discount's proof
      // signs with a copy taken first, zeroed with the others whatever happens.
      const price = input.priceApproval;
      const both: DishInput =
        input.discountApproval !== undefined || price === undefined
          ? input
          : {
              ...input,
              discountApproval: {
                staffId: price.staffId,
                keys: { proofKey: Uint8Array.from(price.keys.proofKey) },
              },
            };
      return forgetting(both, () => {
        requireSell(who);
        return onOrder(orderId, async (order, actor, db) => {
          const asked = await lineInput(db, both, actor);
          try {
            // A dish with no discount, or one that charges the same, needs nobody (TM-2117).
            return replaceLine(order, lineId, asked, actor);
          } catch (error) {
            if (!(error instanceof PosError) || error.code !== 'line_discounted') throw error;
            return discountGivenAgain(db, order, lineId, asked, both, actor);
          }
        });
      });
    },

    repeatRound: (orderId, lineIds, checkId) =>
      selling(async () => {
        const held: { result?: RepeatResult } = {};
        const order = await onOrder(orderId, async (current, actor, db) => {
          const made = await repeatLines(
            current,
            lineIds,
            actor,
            (input, at) => lineInput(db, input, at),
            checkId,
          );
          held.result = made;
          return made.order;
        });
        return { added: [], pieces: 0, skipped: [], ...held.result, order };
      }),

    repriceUnsent: async () => {
      const ids = await serially(async () => {
        const db = await writable(database);
        const rows = await db.query(`SELECT id FROM pos_order WHERE status = 'open'`);
        return rows.map((row) => String(row.id));
      });
      let changed = 0;
      for (const orderId of ids) {
        // One order at a time, after any ticket of it at the printer. An order an Enviar is
        // working on, or with a ticket on paper not saved as sent yet (the next Enviar saves it,
        // under the person who sends), waits for the Enviar, which reprices it itself.
        const done = await serially(async () => {
          if (sendingNow.has(orderId) || onPaper(orderId)) return false;
          const db = await writable(database);
          const before = await readOrder(db, orderId);
          if (before === null) return false;
          const now = clock();
          const { order, changes } = await repricedOnDevice(db, before, who.deviceId, now);
          if (order === before) return false;
          await db.batch(saveOrder(order, now));
          notifyWrite();
          priceNotices.say(orderId, changes);
          return true;
        }, [orderId]);
        if (done) changed += 1;
      }
      return changed;
    },

    orderSame: (fromOrderId, target) =>
      selling(() =>
        serially(async () => {
          const db = await writable(database);
          const now = clock();
          const actor: Actor = { by: who.staffId, deviceId: who.deviceId, now };
          const from = await readOrder(db, fromOrderId);
          if (from === null) throw new PosError('not_found', `order ${fromOrderId} not found`);
          const [open] =
            target.tableId === null
              ? []
              : await db.query(`SELECT id FROM pos_order WHERE status = 'open' AND table_id = ?`, [
                  target.tableId,
                ]);
          const existing = open === undefined ? null : await readOrder(db, String(open.id));
          const build = (input: DishInput, at: Actor) => lineInput(db, input, at);
          if (existing !== null) {
            const made = await copyBillInto(existing, from, actor, build);
            if (made.added.length > 0) {
              await db.batch(saveOrder(made.order, now));
              notifyWrite();
            }
            return made.added.length > 0 ? made : { ...made, order: from };
          }
          const location = await readState<Location>(db, 'location');
          if (location === null) {
            throw new PosError('device_not_ready', 'the device has no snapshot yet');
          }
          const table =
            target.tableId === null
              ? null
              : await readDoc<Table>(db, 'floor_table', target.tableId);
          if (target.tableId !== null && table === null) {
            throw new PosError('not_found', `table ${target.tableId} is not on this device`);
          }
          const [counter] = await db.query(`SELECT value FROM folio_counter WHERE id = 1`);
          const next = Number(counter?.value ?? 0) + 1;
          const folio = `${who.folioPrefix}-${String(next).padStart(4, '0')}`;
          const empty = openOrder(
            {
              location,
              folio,
              table: table === null ? null : { id: table.id, label: table.label },
              guests: null,
              name: table === null ? (target.name ?? null) : null,
            },
            actor,
          );
          const made = await copyBillInto(empty, from, actor, build);
          // Nothing copied: no order, no folio used, the table stays free.
          if (made.added.length === 0) return { ...made, order: from };
          await db.batch([
            {
              sql: `INSERT INTO folio_counter (id, value) VALUES (1, ?)
                  ON CONFLICT (id) DO UPDATE SET value = excluded.value`,
              params: [next],
            },
            ...saveOrder(made.order, now),
          ]);
          notifyWrite();
          return made;
        }),
      ),

    removeDish: (orderId, lineId, options) =>
      selling(() =>
        onOrder(orderId, (order, actor) => {
          const after = removeLine(order, lineId, actor);
          return options?.free === true && after !== order && freesItself(after)
            ? releaseOrder(after, actor)
            : after;
        }),
      ),
    releaseTable: (orderId) =>
      selling(() => onOrder(orderId, (order, actor) => releaseOrder(order, actor))),

    discountLine: (orderId, lineId, input) =>
      discounting(
        input,
        'line_discount',
        () => lineId,
        orderId,
        (order, asked, actor) => discountLine(order, lineId, asked, actor),
      ),
    discountLines: (orderId, lineIds, input) => discountingLines(orderId, lineIds, input),
    discountOrder: (orderId, input) =>
      discounting(
        input,
        'order_discount',
        (order) => order.id,
        orderId,
        (order, asked, actor) => discountOrder(order, asked, actor),
      ),
    removeLineDiscount: (orderId, lineId) =>
      selling(() => onOrder(orderId, (order, actor) => removeLineDiscount(order, lineId, actor))),
    removeOrderDiscount: (orderId) =>
      selling(() => onOrder(orderId, (order, actor) => removeOrderDiscount(order, actor))),

    // The payment that settles the last check closes the order in the same save.
    pay: async (orderId, { authorizer, ...base }) => {
      const takePayment = async (order: Order, actor: Actor, db: LocalDb): Promise<Order> => {
        {
          requirePay(who);
          const shift = await readPaymentShift(db, who.deviceId);
          if (shift === null) {
            // #1449: a waiter's cash needs a cashier's shift to be handed over to
            throw new PosError(
              who.collectsAtTable === true ? 'no_open_shift_waiter' : 'no_open_shift',
              'no cash shift is open on this location',
            );
          }
          const asked = {
            ...base,
            mayAllowBigTip: hasPermission(who.permissions, 'pos.discount'),
            atTable: who.collectsAtTable === true,
          };
          if (authorizer === undefined || !isBigTipOn(order, asked) || asked.mayAllowBigTip) {
            return addPayment(order, asked, actor, shift.id);
          }
          // Validated first (no proof is made for a payment that will be refused), then the
          // one proof for exactly this payment's id, instant and tip.
          const checking = {
            ...asked,
            tipApproval: { authorizedBy: authorizer.staffId, proof: 'checking' },
          };
          const draft = (addPayment(order, checking, actor, shift.id).payments ?? []).at(-1);
          if (draft === undefined)
            throw new PosError('invalid', 'the payment to prove was not made');
          const proof = await proveTipAuthorization(
            authorizer.keys,
            authorizer.staffId,
            actor.deviceId,
            draft.id,
            Date.parse(draft.created_at),
            asked.tip,
          );
          return addPayment(
            order,
            {
              ...checking,
              tipApproval: { authorizedBy: authorizer.staffId, proof },
              fixed: { id: draft.id, at: draft.created_at },
            },
            actor,
            shift.id,
          );
        }
      };
      try {
        return await onOrder(orderId, async (order, actor, db) => {
          const paid = await takePayment(order, actor, db);
          // #1817: a take-out paid when the kitchen has nothing left for it goes with its guest.
          // "Entregar" is a selling act: a cashier without `pos.sell` leaves it to someone who has.
          const closed = closeIfPaid(paid, actor);
          if (
            !hasPermission(who.permissions, 'pos.sell') ||
            !handsOutWithPayment(order, closed, await kitchenDone(db, closed, actor.now))
          ) {
            return paid;
          }
          return recordPickedUp(closed, actor);
        });
      } finally {
        authorizer?.keys.proofKey.fill(0);
      }
    },

    printBill: (orderId, checkId) => selling(() => printDocument(orderId, 'bill', false, checkId)),

    splitEqual: (orderId, parts) =>
      selling(() => onOrder(orderId, (order, actor) => splitEqual(order, parts, actor))),
    splitByItem: (orderId, count, placement, shares = {}) =>
      selling(() =>
        onOrder(orderId, (order, actor) =>
          splitByItem(
            order,
            count,
            new Map(Object.entries(placement)),
            actor,
            new Map(Object.entries(shares)),
          ),
        ),
      ),
    splitBySeat: (orderId) =>
      selling(() => onOrder(orderId, (order, actor) => splitBySeat(order, actor))),
    unsplit: (orderId) => selling(() => onOrder(orderId, (order, actor) => unsplit(order, actor))),
    groupChecks: (orderId, checkIds) =>
      selling(() => onOrder(orderId, (order, actor) => groupBills(order, checkIds, actor))),
    moveLine: (orderId, lineId, checkId) =>
      selling(() => onOrder(orderId, (order, actor) => moveLineTo(order, lineId, checkId, actor))),
    billShown: (orderId, checkId) =>
      selling(async () => {
        await onOrder(orderId, (order, actor) => recordBillShown(order, actor, checkId));
      }),
    printReceipt: (orderId) => printDocument(orderId, 'receipt'),
    reprintReceipt: (orderId) => printDocument(orderId, 'receipt', true),

    // #1036: the sent dishes are voided with the one answer to "was it made" (waste or stock
    // back), each with its own proof, then the check is cancelled; each station that had dishes
    // prints a cancellation ticket.
    cancelOrder: async (orderId, input) => {
      const authorizer = input.authorizer;
      const voidedNow: string[] = [];
      try {
        requireSell(who);
        const done = await onOrder(
          orderId,
          async (order, actor, db) => {
            const eventId = uuidv7(actor.now);
            const asked = {
              eventId,
              reasonCode: input.reasonCode,
              note: input.note,
              authorizedBy: authorizer?.staffId ?? '',
            };
            // Validated first (no proof is made for a cancel that will be refused).
            cancelOrder(order, { ...asked, authorizationProof: 'checking' }, actor);
            // Nothing came of it: no manager, no proof (contract 5.7). With no manager and
            // something sent, the check above already refused.
            if (cameToNothing(order) || authorizer === undefined) {
              return cancelOrder(
                order,
                { ...asked, authorizedBy: '', authorizationProof: '' },
                actor,
              );
            }
            await requireMayVoid(db, authorizer.staffId);
            const hasSent = (order.lines ?? []).some(
              (l) => l.sent_at != null && l.void == null && l.superseded_by == null,
            );
            if (hasSent && input.wasPrepared === undefined) {
              throw new PosError('prepared_needed', 'say whether the dishes were already made');
            }
            let current = order;
            // Each proof zeroes the key it is given: every dish and the event get their own copy.
            const secret = Uint8Array.from(authorizer.keys.proofKey);
            const copy = (): PinKeys => ({ proofKey: Uint8Array.from(secret) });
            try {
              for (const line of order.lines ?? []) {
                if (line.sent_at == null || line.void != null || line.superseded_by != null)
                  continue;
                const lineProof = await proveAuthorization(
                  copy(),
                  asked.authorizedBy,
                  actor.deviceId,
                  'void',
                  line.id,
                  actor.now,
                );
                current = voidLine(
                  current,
                  line.id,
                  {
                    reasonCode: input.reasonCode,
                    note: input.note,
                    wasPrepared: input.wasPrepared ?? false,
                    authorizedBy: asked.authorizedBy,
                    authorizationProof: lineProof,
                  },
                  actor,
                );
                voidedNow.push(line.id);
              }
              // #1082: the proof signs the event's kind and the order, so it is no reopen's;
              // #1090: and the cycle it ends, so it covers no later cancel.
              const proof = await proveEventAuthorization(
                copy(),
                asked.authorizedBy,
                actor.deviceId,
                eventId,
                actor.now,
                'cancelled',
                order.id,
                cancelCycle(current),
              );
              return cancelOrder(current, { ...asked, authorizationProof: proof }, actor);
            } finally {
              secret.fill(0);
            }
          },
          false,
        );
        if (voidedNow.length > 0) await printVoidsQuietly(orderId, voidedNow);
        return (await readOrder(await writable(database), orderId)) ?? done;
      } finally {
        authorizer?.keys.proofKey.fill(0);
      }
    },

    // #1994 (proposed, "fuga-gerente"): the dishes stay cooked (no void, nothing printed); the
    // bill closes with the manager's proof of the `walked_out` event, which signs its cycle.
    walkOut: async (orderId, input) => {
      const { authorizer } = input;
      try {
        requireSell(who);
        return await onOrder(orderId, async (order, actor, db) => {
          const eventId = uuidv7(actor.now);
          const asked = { eventId, note: input.note, authorizedBy: authorizer.staffId };
          // Validated first (no proof is made for a walkout that will be refused).
          walkOut(order, { ...asked, authorizationProof: 'checking' }, actor);
          await requireMayVoid(db, authorizer.staffId);
          // round 1 (security): the proof signs the amount written in `data.amount` (the due)
          const proof = await proveWalkoutAuthorization(
            authorizer.keys,
            authorizer.staffId,
            actor.deviceId,
            eventId,
            actor.now,
            { orderId: order.id, cycle: cancelCycle(order), amount: order.totals.due },
          );
          return walkOut(order, { ...asked, authorizationProof: proof }, actor);
        });
      } finally {
        authorizer.keys.proofKey.fill(0);
      }
    },

    reprintVoid: async (orderId, stationId) => {
      requireSell(who);
      const [one] = await printVoided(orderId, null, stationId);
      if (one === undefined) {
        throw new PosError('nothing_voided', `station ${stationId} has no cancelled dish`);
      }
      return one.outcome;
    },

    voidDish: async (orderId, lineId, input) => {
      const { authorizer } = input;
      if (authorizer === null) {
        // Their own right to void (checked on the staff list this tablet holds), no PIN.
        const done = await onOrder(orderId, async (order, actor, db) => {
          await requireMayVoid(db, actor.by);
          return voidLine(
            order,
            lineId,
            { ...input, authorizedBy: null, authorizationProof: null },
            actor,
          );
        });
        await printVoidsQuietly(orderId, [lineId]);
        return (await readOrder(await writable(database), orderId)) ?? done;
      }
      return (await voidByPin(orderId, lineId, input, authorizer, false)).order;
    },

    voidDishSoldOut: async (orderId, lineId, input) => {
      const { authorizer } = input;
      if (authorizer === null) {
        // D4: a sold-out mark from the menu takes a manager's PIN every time.
        throw new PosError('authorization_needed', 'a sold-out mark needs a manager PIN');
      }
      return voidByPin(orderId, lineId, input, authorizer, true);
    },

    remakeDish: async (orderId, lineId, input) => {
      let eventId = '';
      // Saved first, never closing or reopening anything (`settle` off): a paid check stays paid.
      const done = await selling(() =>
        onOrder(
          orderId,
          async (order, actor, db) => {
            const stations = await readStations(db);
            const line = order.lines?.find((l) => l.id === lineId);
            const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
            // #1725: a part of a combo is remade at its own station (its drink at Barra).
            const own =
              line === undefined ? [] : lineStationsOf(line, stations, fallback?.id ?? null);
            // #1811: a dish the cook moved with "Pasar a…" is made again where it is now.
            const kitchen = await readKitchenStaff(db);
            const moved = line !== undefined && movesOf(order, kitchen).has(line.id);
            const stationId =
              line !== undefined && moved
                ? dishStationOf(order, line, stations, kitchen)
                : input.stationId !== undefined && own.includes(input.stationId)
                  ? input.stationId
                  : (own[0] ?? null);
            // #1673: it comes after the newest REHACER of the dish this tablet holds, if any.
            // TODO: #1680 tell the waiter when the remake replaced the open ticket.
            const replaces = replacesFor(order, lineId);
            const after = recordRemake(
              order,
              lineId,
              { note: input.note, reasonCode: input.reasonCode, stationId, replaces },
              actor,
            );
            eventId = after.events?.at(-1)?.id ?? '';
            return after;
          },
          false,
        ),
      );
      let outcome: PrintOutcome | null = null;
      try {
        outcome = await printRemake(orderId, eventId);
      } catch {
        // The remake is saved; the order says nothing came out only when the driver said so.
      }
      return { order: (await readOrder(await writable(database), orderId)) ?? done, outcome };
    },

    changeExtras: async (orderId, lineId, input) => {
      const { authorizer } = input;
      let result: ChangeExtrasResult | null = null;
      let done: Order;
      try {
        done = await selling(() =>
          onOrder(orderId, async (order, actor, db) => {
            const line = order.lines?.find((l) => l.id === lineId);
            if (line === undefined) {
              throw new PosError('not_found', `line ${lineId} is not in the order`);
            }
            const item = await readDoc<MenuItem>(db, 'menu_item', line.menu_item_id);
            const groups: ModifierGroup[] = [];
            for (const groupId of item?.modifier_group_ids ?? []) {
              const group = await readDoc<ModifierGroup>(db, 'modifier_group', groupId);
              if (group !== null) groups.push(group);
            }
            const stations = await readStations(db);
            const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
            const sentTo = line.station_id ?? fallback?.id ?? null;
            const modifiers = modifiersFor(line, input.options, groups, sentTo);
            const lower = priceDrop(line, modifiers) > 0;
            const base = {
              modifiers,
              mayVoid: false,
              made: alreadyMade(order, line, await readKitchenStaff(db)),
              stationId: lineStationsOf(line, stations, fallback?.id ?? null)[0] ?? null,
            };
            if (!lower || authorizer === null) {
              // A lower price with nobody's PIN: the person's own right to void, on this list.
              if (lower) await requireMayVoid(db, actor.by);
              const own = { ...base, mayVoid: lower, authorizedBy: null, authorizationProof: null };
              result = changeExtrasLine(order, lineId, own, actor);
              return result.order;
            }
            await requireMayVoid(db, authorizer.staffId);
            const asked = { ...base, authorizedBy: authorizer.staffId };
            // Validated first (no proof is made for a change that will be refused).
            changeExtrasLine(order, lineId, { ...asked, authorizationProof: 'checking' }, actor);
            const proof = await proveAuthorization(
              authorizer.keys,
              authorizer.staffId,
              actor.deviceId,
              'void',
              lineId,
              actor.now,
            );
            result = changeExtrasLine(
              order,
              lineId,
              { ...asked, authorizationProof: proof },
              actor,
            );
            return result.order;
          }),
        );
      } finally {
        authorizer?.keys.proofKey.fill(0);
      }
      let outcome: PrintOutcome | null = null;
      const made = result as ChangeExtrasResult | null;
      try {
        if (made?.remakeId != null) outcome = await printRemake(orderId, made.remakeId);
        else if (made !== null) outcome = await printChange(orderId, made.lineId, made.change);
      } catch {
        // The change is saved; the order says nothing came out only when the driver said so.
      }
      return { order: (await readOrder(await writable(database), orderId)) ?? done, outcome };
    },

    moveTable: (orderId, tableId) =>
      selling(() =>
        onOrder(orderId, async (order, actor, db) => {
          const table = await readDoc<Table>(db, 'floor_table', tableId);
          if (table === null || table.is_active === false) {
            throw new PosError('not_found', `table ${tableId} is not on this device`);
          }
          if (order.table_id === tableId) return order;
          const [taken] = await db.query(
            `SELECT id FROM pos_order WHERE status = 'open' AND table_id = ? AND id <> ?`,
            [tableId, orderId],
          );
          if (taken !== undefined) {
            throw new PosError('table_taken', `table ${table.label} already has an open order`);
          }
          return moveTable(order, { id: table.id, label: table.label }, actor);
        }),
      ),

    leaveTable: (orderId, channel) =>
      selling(() => onOrder(orderId, (order, actor) => leaveTable(order, channel, actor))),

    setGuests: (orderId, guests) =>
      selling(() => onOrder(orderId, (order, actor) => setGuests(order, guests, actor))),

    setTableNote: (orderId, note) =>
      selling(() => onOrder(orderId, (order, actor) => setTableNote(order, note, actor))),

    markKitchenReady: (orderId, stationId, lineIds, remakeIds = []) =>
      kitchening(() =>
        onOrder(
          orderId,
          (order, actor) =>
            recordKitchenReady(
              order,
              {
                station_id: stationId,
                line_ids: [...lineIds],
                ...(remakeIds.length === 0 ? {} : { remake_ids: [...remakeIds] }),
              },
              actor,
            ),
          false,
        ),
      ),

    recallKitchenReady: (orderId, stationId, readyEventIds) =>
      kitchening(() =>
        onOrder(
          orderId,
          (order, actor) =>
            recordKitchenRecalled(
              order,
              { station_id: stationId, event_ids: [...readyEventIds] },
              actor,
            ),
          false,
        ),
      ),

    recallKitchenDish: (orderId, stationId, lineId, readyEventIds) =>
      kitchening(() =>
        onOrder(
          orderId,
          (order, actor) =>
            recordDishRecalled(
              order,
              { station_id: stationId, event_ids: [...readyEventIds], line_id: lineId },
              actor,
            ),
          false,
        ),
      ),

    moveKitchenDish: (orderId, lineId, toStationId) =>
      kitchening(async () => {
        let eventId: string | null = null;
        const order = await onOrder(
          orderId,
          async (current, actor, db) => {
            const stations = await readStations(db);
            const kitchen = await readKitchenStaff(db);
            const line = current.lines?.find((l) => l.id === lineId);
            if (
              line?.sent_at == null ||
              line.void != null ||
              current.status === 'cancelled' ||
              partStationsOf(line).size > 0
            ) {
              throw new PosError('not_movable', `line ${lineId} cannot change station`);
            }
            if (!stations.some((s) => s.id === toStationId)) {
              throw new PosError('not_found', `station ${toStationId} is not on this device`);
            }
            // Where the shared rule has the dish (its raw station, as the server reads it), so a
            // move this tablet skips is one the server would not count either.
            const here =
              movesOf(current, kitchen).get(lineId)?.stationId ?? line.station_id ?? null;
            if (here === toStationId) return current;
            const from = here ?? dishStationOf(current, line, stations, kitchen);
            if (readyLineIds(current, kitchen).has(lineId)) {
              throw new PosError('dish_ready', `line ${lineId} is ready where it is`);
            }
            const after = recordKitchenMoved(
              current,
              { line_id: lineId, from_station_id: from ?? '', to_station_id: toStationId },
              actor,
            );
            eventId = after.events?.at(-1)?.id ?? null;
            return after;
          },
          false,
        );
        return { order, eventId };
      }),

    printKitchenMove: (orderId, eventId) => printMove(orderId, eventId),

    markAllergyChecked: (orderId, stationId, lineIds, tableAllergyIds = []) =>
      kitchening(() =>
        onOrder(
          orderId,
          (order, actor) =>
            recordAllergyChecked(
              order,
              {
                station_id: stationId,
                line_ids: [...lineIds],
                table_allergy_ids: [...tableAllergyIds],
              },
              actor,
            ),
          false,
        ),
      ),

    // TODO: #1779 print an "ALERGIA EN LA MESA" slip for the dishes already sent.
    markTableAllergy: (orderId, input) =>
      selling(() => onOrder(orderId, (order, actor) => recordTableAllergy(order, input, actor))),

    vouchEvent: async (orderId, eventId, { staffId, keys }) => {
      try {
        return await kitchening(() =>
          onOrder(
            orderId,
            async (order, actor) => {
              if (!(order.events ?? []).some((e) => e.id === eventId && e.unproven === true)) {
                throw new PosError('not_found', 'no event of this order to vouch for');
              }
              const vouchId = uuidv7(actor.now);
              const proof = await proveEventAuthorization(
                keys,
                staffId,
                actor.deviceId,
                vouchId,
                actor.now,
                'event_vouched',
                order.id,
                order.reopen_count ?? 0, // the cycle the vouch's `data.cycle` names
              );
              return recordEventVouched(
                order,
                { eventId, authorizedBy: staffId, authorizationProof: proof, vouchId },
                actor,
              );
            },
            false,
          ),
        );
      } finally {
        keys.proofKey.fill(0);
      }
    },

    markServed: (orderId, lineIds, tappedAt, remakeIds, eventId) =>
      selling(() =>
        onOrder(
          orderId,
          (order, actor) =>
            recordServed(
              order,
              lineIds,
              tappedAt === undefined ? actor : { ...actor, now: Math.min(tappedAt, actor.now) },
              remakeIds,
              eventId,
            ),
          false,
        ),
      ),

    saveHeldServedForDevice: ({ orderId, lineIds, remakeIds, eventId, by, tappedAt }) =>
      onOrder(
        orderId,
        async (order, actor, db) => {
          // Deliberately no `is_active` check: the tap happened while they worked; a person let
          // go since still stands behind it (the server checks their PIN session at the tap).
          const [row] = await db.query(`SELECT doc FROM staff WHERE id = ?`, [by]);
          const person = row === undefined ? null : (JSON.parse(String(row.doc)) as PosStaff);
          if (person === null || !hasPermission(person.permissions, 'pos.sell')) {
            throw new PosError('sell_permission_missing', 'the person who tapped may not sell');
          }
          const tapper = { by, deviceId: actor.deviceId, now: Math.min(tappedAt, actor.now) };
          return recordServed(order, lineIds, tapper, remakeIds, eventId);
        },
        false,
      ),

    setName: (orderId, name) =>
      selling(() => onOrder(orderId, (order, actor) => setName(order, name, actor))),

    setPickup: (orderId, pickupAt) =>
      selling(() =>
        onOrder(orderId, (order, actor) => {
          // A take-out that already fired by time stays in the kitchen: a new pickup time clears
          // `pickup_due_at`, which would hold the cooking dishes again until the server answers.
          // Sent "Ahora" and then given a time counts too: those dishes are already cooking. Only
          // a send with a dish still standing (not cancelled, not replaced) is cooking.
          const live = new Set(
            (order.lines ?? [])
              .filter((line) => line.void == null && line.superseded_by == null)
              .map((line) => line.id),
          );
          const sends = (order.events ?? []).filter(
            (e) =>
              e.kind === 'sent' &&
              Array.isArray(e.data?.line_ids) &&
              e.data.line_ids.some((lineId) => live.has(String(lineId))),
          );
          const inKitchen = sends.length > 0 && !heldFromKitchen(order, stampedToServer(actor.now));
          const changed = setPickup(order, pickupAt, actor);
          // Dated now, never back at the Enviar: the server proves each event against its
          // person's PIN session at its instant. So an order sent "Ahora" and timed later shows
          // its Cocina wait from the time was set.
          // TODO: TM-1649 follow-up: keep that wait from the first Enviar (a field of the event).
          return inKitchen && changed !== order ? recordKitchenFired(changed, actor) : changed;
        }),
      ),

    fireKitchen: (orderId) =>
      selling(() => onOrder(orderId, (order, actor) => recordKitchenFired(order, actor))),

    handOut: (orderIds) =>
      selling(async () => {
        // Each bill of the bag on its own: one reopened on another tablet meanwhile (it is back in
        // "Sin mesa") does not keep the others from going out; only when none could is it refused.
        const done: Order[] = [];
        let refused: PosError | null = null;
        for (const orderId of orderIds) {
          try {
            done.push(await onOrder(orderId, (order, actor) => recordPickedUp(order, actor)));
          } catch (failure) {
            if (!(failure instanceof PosError) || failure.code !== 'not_awaiting_pickup') {
              throw failure;
            }
            refused ??= failure;
          }
        }
        if (done.length === 0 && refused !== null) throw refused;
        return done;
      }),

    // The device's own entry (a ticket for dishes already sent is no sale act): no person needed.
    printHeldKitchenForDevice: (orderId, eventId) => printHeld(orderId, eventId),

    changeWaiter: (orderId, staffId) =>
      selling(() =>
        onOrder(orderId, async (order, actor, db) => {
          const [row] = await db.query(`SELECT doc FROM staff WHERE id = ?`, [staffId]);
          const person = row === undefined ? null : (JSON.parse(String(row.doc)) as PosStaff);
          if (
            person === null ||
            !person.is_active ||
            !hasPermission(person.permissions, 'pos.sell')
          ) {
            throw new PosError('waiter_not_allowed', 'that person may not take orders');
          }
          return changeWaiter(order, staffId, actor);
        }),
      ),

    mergeOrders: async (sourceId, targetId, authorizer) => {
      try {
        requireSell(who);
        return await serially(async () => {
          const db = await writable(database);
          await settlePrinted(db, sourceId);
          await settlePrinted(db, targetId);
          const source = await readOrder(db, sourceId);
          const target = await readOrder(db, targetId);
          if (source === null || target === null) {
            throw new PosError('not_found', 'an order of the merge is not on this device');
          }
          const now = clock();
          const actor: Actor = { by: who.staffId, deviceId: who.deviceId, now };
          const block = mergeBlock(source, target);
          if (block !== null) throw block;
          /**
           * TM-2111 (proposed): a join #2001 allowed gives the whole-bill percent to the dishes
           * that come in, so a percent held at its cap is given again at what it is worth now: on
           * the joiner's own name if they may discount (no cap), else on the PIN of the manager
           * who allowed the join (a new cap, signed). The join sheet says the discount covers them.
           */
          const recapAtJoin = async (kept: Order): Promise<Order> => {
            const held = kept.discount;
            const mayGive = hasPermission(who.permissions, 'pos.discount');
            if (
              held?.kind !== 'percent' ||
              held.cap == null ||
              held.percent == null ||
              !spreadsBillDiscount(source, target) ||
              (!mayGive && authorizer === undefined)
            ) {
              return kept;
            }
            const asked: DiscountInput = {
              kind: 'percent',
              percent: held.percent,
              reasonCode: held.reason_code,
              note: held.note ?? null,
              // TM-2277: given again for the same group of dishes
              scope: held.scope ?? null,
            };
            if (mayGive || authorizer === undefined) return discountOrder(kept, asked, actor);
            // The PIN allows the percent of the dishes that come in, never of dishes rung on the
            // bill since the first PIN (the old cap held those back; "Pedir PIN para ampliar"
            // gives them): the old cap plus the percent of what the join brought (TM-2277: of the
            // discount's group alone).
            const group = held.scope ?? null;
            const brought = (orderDiscountBase(kept, group) -
              orderDiscountBase(target, group)) as Centavos;
            const added = brought > 0 ? discountAmount(brought, { ...held, cap: null }) : 0;
            const signing = {
              ...asked,
              authorizedBy: authorizer.staffId,
              cap: (held.cap + added) as Centavos,
            };
            const draft = discountOrder(
              kept,
              { ...signing, authorizationProof: 'checking' },
              actor,
            );
            const given = draft.discount;
            if (given == null) throw new PosError('invalid', 'the discount to prove was not made');
            const proof = await proveDiscountAuthorization(
              { proofKey: authorizer.keys.proofKey.slice() },
              authorizer.staffId,
              actor.deviceId,
              'order_discount',
              kept.id,
              Date.parse(given.at),
              discountSignedOf(given),
            );
            return discountOrder(kept, { ...signing, authorizationProof: proof }, actor);
          };
          const plan = await copyPlan(source, target);
          let input: Parameters<typeof mergeOrders>[3] = {};
          const sent = sentToMove(source);
          const discounted = discountedToCopy(source);
          // #1096: the same question the server asks (a voided sent dish counts, and a manager's
          // own merge of a reopened check needs a PIN to sign its cancel).
          const needsVoid = mergeNeedsManager(source, hasPermission(who.permissions, 'pos.void'));
          // #2001: a discount on the whole target covers the dishes that come in: the same
          // `pos.discount` as a dish discount that goes with its copy.
          const needsDiscount = joinNeedsDiscount(
            source,
            target,
            hasPermission(who.permissions, 'pos.discount'),
          );
          if ((needsVoid || needsDiscount) && authorizer === undefined) {
            throw new PosError(
              'authorization_needed',
              'authorization needed: a manager must allow joining dishes already sent or discounted',
            );
          }
          // Voiding what the kitchen has needs `pos.void`, and a discount that goes with a dish
          // needs `pos.discount`: the person's own, or a manager's PIN. `proveAuthorization` wipes
          // the key it is given: each proof gets its own copy.
          if (authorizer !== undefined && (needsVoid || needsDiscount)) {
            // The sheet offers only the right people, but a PIN's owner is checked here too: the
            // server flags `permission_missing` for a proof by someone who may not allow it (#929).
            const [row] = await db.query(`SELECT doc FROM staff WHERE id = ?`, [
              authorizer.staffId,
            ]);
            const approver = row === undefined ? null : (JSON.parse(String(row.doc)) as PosStaff);
            if (
              approver === null ||
              !approver.is_active ||
              (needsVoid && !hasPermission(approver.permissions, 'pos.void')) ||
              (needsDiscount && !hasPermission(approver.permissions, 'pos.discount'))
            ) {
              throw new PosError('approver_not_allowed', 'that person may not allow this join');
            }
            const key = () => ({ proofKey: authorizer.keys.proofKey.slice() });
            if (needsVoid) {
              const proofs: Record<string, string> = {};
              for (const line of sent) {
                proofs[line.id] = await proveAuthorization(
                  key(),
                  authorizer.staffId,
                  actor.deviceId,
                  'void',
                  line.id,
                  actor.now,
                );
              }
              // #1093: the cancel that ends the source is signed too: its kind, order, cycle and
              // instant (1 ms after the merge's, as `mergeOrders` stamps it).
              const cancelEventId = uuidv7(actor.now);
              const cancelProof = await proveEventAuthorization(
                key(),
                authorizer.staffId,
                actor.deviceId,
                cancelEventId,
                actor.now + 1,
                'cancelled',
                source.id,
                cancelCycle(source),
              );
              input = { authorizedBy: authorizer.staffId, proofs, cancelEventId, cancelProof };
            }
            if (needsDiscount) {
              // A discount's proof is bound to its line's id: each copy needs its own.
              const copyIds = Object.fromEntries(
                Object.entries(plan).map(([lineId, spec]) => [lineId, spec.id]),
              );
              const discountProofs: Record<string, string> = {};
              for (const line of discounted) {
                const copyId = copyIds[line.id] ?? '';
                const given = line.discount;
                if (given == null) continue;
                const signed = discountSignedOf(given);
                discountProofs[copyId] = await proveDiscountAuthorization(
                  key(),
                  authorizer.staffId,
                  actor.deviceId,
                  'line_discount',
                  copyId,
                  actor.now,
                  signed,
                );
              }
              input = { ...input, copyIds, discountsBy: authorizer.staffId, discountProofs };
              if (spreadsBillDiscount(source, target)) {
                // #2001: the join's own `merged_in` event, signed: its kind, the bill that
                // stays, that bill's cycle and the instant of the merge.
                const eventId = uuidv7(actor.now);
                const proof = await proveEventAuthorization(
                  key(),
                  authorizer.staffId,
                  actor.deviceId,
                  eventId,
                  actor.now,
                  'merged_in',
                  target.id,
                  cancelCycle(target),
                );
                input = { ...input, billDiscount: { by: authorizer.staffId, eventId, proof } };
              }
            }
          }
          // #1440: each copy's id is made from its dish and the target, as every fold's is, so a
          // dish two tablets folded once into each of the two bills goes over once.
          const merged = mergeOrders(source, target, actor, { ...input, plan });
          const joined = { ...merged, target: await recapAtJoin(merged.target) };
          // Both orders are queued at the same time (the older one), and the outbox keeps orders joined by
          // `merged_into_order_id` together in one push (`outbox.nextBatch`, TM-850).
          await db.batch([
            ...saveOrder(joined.source, now),
            ...saveOrder(joined.target, now),
            // Queue both as one, at the older waiting time of the two: joining must not clear the
            // "more than a day without uploading" warning for a sale that is still unsent (#1014).
            {
              sql: `UPDATE order_pending SET queued_at = (
                      SELECT MIN(queued_at) FROM order_pending WHERE order_id IN (?, ?)
                    ) WHERE order_id IN (?, ?)`,
              params: [joined.source.id, joined.target.id, joined.source.id, joined.target.id],
            },
          ]);
          notifyWrite();
          return joined.target;
        }, [sourceId, targetId]);
      } finally {
        authorizer?.keys.proofKey.fill(0);
      }
    },

    joinTableBills: async (tableId, how) => {
      requireSell(who);
      // Like `mergeOrders`, it waits for a ticket on its way to the printer for any bill of the table.
      const rows = await (
        await writable(database)
      ).query(`SELECT id FROM pos_order WHERE status = 'open' AND table_id = ?`, [tableId]);
      const stays = await serially(
        async () => {
          const db = await writable(database);
          return joinTableBills(
            {
              db,
              who: { by: who.staffId, deviceId: who.deviceId },
              clock,
              settle: (orderId) => settlePrinted(db, orderId),
              read: (orderId) => readOrder(db, orderId),
              save: saveOrder,
            },
            tableId,
            how,
          );
        },
        rows.map((row) => String(row.id)),
      );
      if (stays !== null) notifyWrite();
      return stays;
    },

    rescueStrandedDishes: async () => {
      requireSell(who);
      const moved = await serially(async () => {
        const db = await writable(database);
        return rescueStranded({
          db,
          who: { by: who.staffId, deviceId: who.deviceId },
          clock,
          settle: (orderId) => settlePrinted(db, orderId),
          read: (orderId) => readOrder(db, orderId),
          save: saveOrder,
        });
      });
      if (moved.length > 0) notifyWrite();
      return moved;
    },

    // A reopen another device made too is merged by the server into one step; the tablet counts
    // the same (pinned in orderStore.reopen.test.ts) and shows the rest after the next pull.
    reopenOrder: async (orderId, input) => {
      const { staffId, keys } = input.authorizer;
      try {
        return await onOrder(
          orderId,
          async (order, actor) => {
            const eventId = uuidv7(actor.now);
            const asked = { ...input, eventId, authorizedBy: staffId };
            // Validated first (no proof is made for a reopen that will be refused).
            reopenOrder(order, { ...asked, authorizationProof: 'checking' }, actor);
            const proof = await proveEventAuthorization(
              keys,
              staffId,
              actor.deviceId,
              eventId,
              actor.now,
              'reopened',
              order.id,
              reopenCycle(order), // #1090: the cycle it starts
            );
            return reopenOrder(order, { ...asked, authorizationProof: proof }, actor);
          },
          false,
        );
      } finally {
        keys.proofKey.fill(0);
      }
    },

    refundDish: async (orderId, { authorizer, ...input }) => {
      const { staffId, keys } = authorizer;
      try {
        requirePay(who);
        return await onOrder(
          orderId,
          async (order, actor, db) => {
            const shift = await readPaymentShift(db, who.deviceId);
            if (shift === null) {
              throw new PosError('no_open_shift_refund', 'no cash shift is open on this tablet');
            }
            const eventId = uuidv7(actor.now);
            const asked = { ...input, eventId, shiftId: shift.id, authorizedBy: staffId };
            // Validated first (no proof is made for a refund that will be refused); #1689: the
            // proof signs the money and dishes the event says, read from it.
            const checking = recordDishRefund(
              order,
              { ...asked, authorizationProof: 'checking' },
              actor,
            );
            const proof = await proveDishRefundAuthorization(
              keys,
              staffId,
              actor.deviceId,
              eventId,
              actor.now,
              refundSigned(checking, eventId),
            );
            return recordDishRefund(order, { ...asked, authorizationProof: proof }, actor);
          },
          false,
        );
      } finally {
        keys.proofKey.fill(0);
      }
    },

    refundWholeBill: async (orderId, { authorizer, reasonCode, expectedParts }) => {
      const { staffId, keys } = authorizer;
      try {
        requirePay(who);
        return await onOrder(
          orderId,
          async (order, actor, db) => {
            const shift = await readPaymentShift(db, who.deviceId);
            if (shift === null) {
              throw new PosError('no_open_shift_refund', 'no cash shift is open on this tablet');
            }
            const parts = wholeBillRefund(order)?.parts.length ?? 0;
            const eventIds = Array.from({ length: parts }, () => uuidv7(actor.now));
            const asked = {
              wholeBillId: uuidv7(actor.now),
              eventIds,
              shiftId: shift.id,
              reasonCode,
              expectedParts,
              authorizedBy: staffId,
            };
            // Validated first (no proof is made for a refund that will be refused); each part's
            // proof signs the money and dishes its event says, read from it, from the one PIN.
            const checking = recordWholeBillRefund(
              order,
              { ...asked, proofs: Object.fromEntries(eventIds.map((e) => [e, 'checking'])) },
              actor,
            );
            const proofs: Record<string, string> = {};
            for (const eventId of eventIds) {
              proofs[eventId] = await proveDishRefundAuthorization(
                { proofKey: Uint8Array.from(keys.proofKey) },
                staffId,
                actor.deviceId,
                eventId,
                actor.now,
                refundSigned(checking, eventId),
              );
            }
            return recordWholeBillRefund(order, { ...asked, proofs }, actor);
          },
          false,
        );
      } finally {
        keys.proofKey.fill(0);
      }
    },

    fixChange: async (orderId, { authorizer, paymentId, changeGiven }) => {
      try {
        requirePay(who);
        return await onOrder(
          orderId,
          async (order, actor, db) => {
            const eventId = uuidv7(actor.now);
            const asked = { eventId, paymentId, changeGiven };
            if (authorizer === undefined) {
              // No PIN: the person who took the payment, in the drawer it went into
              const pay = (order.payments ?? []).find((p) => p.id === paymentId);
              const shift = await readPaymentShift(db, who.deviceId);
              if (
                pay?.created_by !== who.staffId ||
                !hasPermission(who.permissions, 'pos.cash_movement') ||
                shift?.id !== pay.shift_id
              ) {
                throw new PosError(
                  'authorization_needed',
                  'authorization needed: a manager must allow this correction with their PIN',
                );
              }
              return recordChangeFix(order, asked, actor);
            }
            await requireMayReopen(db, authorizer.staffId);
            // Validated first (no proof is made for a correction that will be refused).
            // #1810: the proof signs the change, payment and drawer the event says, read from it
            const checking = recordChangeFix(
              order,
              { ...asked, authorizedBy: authorizer.staffId, authorizationProof: 'checking' },
              actor,
            );
            const proof = await proveChangeFixAuthorization(
              authorizer.keys,
              authorizer.staffId,
              actor.deviceId,
              eventId,
              actor.now,
              changeFixSigned(checking, eventId),
            );
            return recordChangeFix(
              order,
              { ...asked, authorizedBy: authorizer.staffId, authorizationProof: proof },
              actor,
            );
          },
          false,
        );
      } finally {
        authorizer?.keys.proofKey.fill(0);
      }
    },

    reversePayment: async (orderId, paymentId, input) => {
      const { staffId, keys } = input.authorizer;
      try {
        requirePay(who);
        return await onOrder(orderId, async (order, actor) => {
          const asked = { ...input, authorizedBy: staffId };
          // Validated first (no proof is made for a reversal that will be refused).
          reversePayment(order, paymentId, { ...asked, authorizationProof: 'checking' }, actor);
          const proof = await proveAuthorization(
            keys,
            staffId,
            actor.deviceId,
            'reversal',
            paymentId,
            actor.now,
          );
          return reversePayment(order, paymentId, { ...asked, authorizationProof: proof }, actor);
        });
      } finally {
        keys.proofKey.fill(0);
      }
    },

    // Not settled: the bill stays closed, paid as it was, by another method.
    changePaymentMethod: async (orderId, paymentId, { authorizer, ...input }) => {
      const { staffId, keys } = authorizer;
      // each proof zeroes the key it used: a big carried tip's is made with its own copy, which
      // is zeroed here too whatever happens
      const spare: { keys: PinKeys | null } = { keys: null };
      try {
        requirePay(who);
        return await onOrder(
          orderId,
          async (order, actor, db) => {
            // the sheet offers only managers; the store does not trust it (the server flags)
            await requireMayVoid(db, staffId);
            const shift = await readPaymentShift(db, who.deviceId);
            if (shift === null) {
              throw new PosError('no_open_shift_change', 'no cash shift is open on this tablet');
            }
            // #1592: a tip a payout already paid would be owed again on the new payment; the
            // sheet says so before the PIN, and this holds when it had not read it yet
            if (tipPaidOutOf(order, paymentId, await allStandingMovements(db)) !== null) {
              throw new PosError('tip_paid_out', 'a payout already paid this payment’s tip');
            }
            const mayAllowBigTip = hasPermission(who.permissions, 'pos.discount');
            const needsTip = !mayAllowBigTip && changeNeedsTipProof(order, paymentId);
            const asked = {
              ...input,
              authorizedBy: staffId,
              atTable: who.collectsAtTable === true,
              mayAllowBigTip,
              newId: uuidv7(actor.now),
            };
            // Validated first (no proof is made for a change that will be refused).
            changePaymentMethod(
              order,
              paymentId,
              { ...asked, authorizationProof: 'checking', ...(needsTip ? { tipProof: '-' } : {}) },
              actor,
              shift.id,
            );
            if (needsTip) spare.keys = { proofKey: Uint8Array.from(keys.proofKey) };
            // TODO: #1843 a change_method proof that also signs the new payment's id, method, drawer
            const proof = await proveAuthorization(
              keys,
              staffId,
              actor.deviceId,
              'reversal',
              paymentId,
              actor.now,
            );
            const old = (order.payments ?? []).find((p) => p.id === paymentId);
            // #858: a big carried tip is allowed by the same PIN, for the new payment's id at its
            // `created_at` (the old payment's, as the server checks it)
            const tipProof =
              spare.keys !== null && old !== undefined
                ? await proveTipAuthorization(
                    spare.keys,
                    staffId,
                    actor.deviceId,
                    asked.newId,
                    Date.parse(old.created_at),
                    old.tip ?? 0,
                  )
                : undefined;
            return changePaymentMethod(
              order,
              paymentId,
              {
                ...asked,
                authorizationProof: proof,
                ...(tipProof === undefined ? {} : { tipProof }),
              },
              actor,
              shift.id,
            );
          },
          false,
        );
      } finally {
        keys.proofKey.fill(0);
        spare.keys?.proofKey.fill(0);
      }
    },

    // Not settled: the reversed payment leaves the check owing, so nothing closes it again.
    undoCharge: (orderId, paymentId) => {
      requirePay(who);
      return onOrder(orderId, (order, actor) => undoCharge(order, paymentId, actor), false);
    },

    // Anyone may close a check again once it is paid: `onOrder` closes what is paid in full.
    closeAgain: (orderId) => onOrder(orderId, (order) => order),

    closeAtZero: async (orderId) => {
      requirePay(who);
      return onOrder(orderId, async (order, actor, db) => {
        const closed = closeAtZero(order, actor);
        // #1817: as Cobrar, a take-out the kitchen has nothing left for goes with its guest.
        if (
          !hasPermission(who.permissions, 'pos.sell') ||
          !handsOutWithPayment(order, closed, await kitchenDone(db, closed, actor.now))
        ) {
          return closed;
        }
        return recordPickedUp(closed, actor);
      });
    },

    reprintKitchen: async (orderId, stationId, sentEventId) => {
      requireSell(who);
      return printOne(
        orderId,
        async () => {
          const db = await writable(database);
          const first = await readOrder(db, orderId);
          if (first === null) {
            throw new PosError('not_found', `order ${orderId} is not on this device`);
          }
          const stations = await readStations(db);
          const station = stations.find((s) => s.id === stationId);
          // A dish with no station is cooked where "enviar" sends it: the first kitchen station.
          const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
          // TM-2126: the last ticket the station drew; a send of dishes another tablet had
          // already sent drew none, and a ticket shows only the dishes its send drew.
          const drawn = ticketLines(first, (e) => stationOf(e, stations));
          const sent = [...(first.events ?? [])]
            .filter(
              (e) =>
                e.kind === 'sent' &&
                e.data?.station_id === stationId &&
                (sentEventId === undefined || e.id === sentEventId) &&
                (drawn.get(e.id)?.length ?? 0) > 0,
            )
            .sort(bySend)
            .at(-1);
          // #1302: a dish part-voided since stands as the line that holds the rest.
          const wanted = liveLineIds(first, sent === undefined ? [] : (drawn.get(sent.id) ?? []));
          // #1130: dishes sent anyway whose ticket never came out go on the copy too, and the
          // copy says the first may be missing: "a REIMPRESIÓN with no original is the order".
          // TM-2272: a copy of one round holds that round's dishes only.
          const owedIds = unprintedKitchenLines(first, stationId);
          if (sentEventId === undefined) for (const id of owedIds) wanted.add(id);
          const lines = (first.lines ?? []).filter(
            (line) => wanted.has(line.id) && line.void == null && line.superseded_by == null,
          );
          const neverCameOut = lines.some((line) => owedIds.has(line.id));
          if (station === undefined || sent === undefined || lines.length === 0) {
            throw new PosError('nothing_sent', `station ${stationId} has no ticket to copy`);
          }
          const context = await readTicketContext(db);
          if (context === null) {
            throw new PosError('device_not_ready', 'the device has no snapshot yet');
          }
          const lineIds = lines.map((line) => line.id);
          const copies = (first.events ?? []).filter(
            (e) => e.kind === 'reprinted' && e.data?.station_id === stationId,
          ).length;
          const job: PrintJob = {
            // Each copy is its own job: a driver that skips ids it already printed must not skip it.
            id: `${orderId}:${station.id}:${lineIds.join(',')}:copy:${String(copies)}`,
            stationId: station.id,
            stationName: station.name,
            ticket: {
              ...kitchenTicket({
                order: first,
                station,
                lines: partsAt(lines, station.id, stations),
                // An addition when this station had another ticket before this one.
                addition: (first.lines ?? []).some(
                  (line) =>
                    !wanted.has(line.id) &&
                    (((stations.some((s) => s.id === line.station_id)
                      ? line.station_id
                      : fallback?.id) === stationId &&
                      line.sent_at != null &&
                      line.sent_at < sent.at) ||
                      // #1725: or an earlier combo's part here (its drink at Barra).
                      (partStationsOf(line).has(stationId) &&
                        (first.events ?? []).some(
                          (e) =>
                            e.kind === 'sent' &&
                            e.data?.station_id === stationId &&
                            Array.isArray(e.data.line_ids) &&
                            e.data.line_ids.includes(line.id) &&
                            e.at < sent.at,
                        ))),
                ),
                ...(neverCameOut ? { firstMayBeMissing: true } : {}),
                sentAt: sent.at,
                context,
              }),
              copy: true,
            },
          };
          return { job, keep: { first, lineIds } };
        },
        async ({ first, lineIds }, outcome) => {
          const db = await writable(database);
          if (!outcome.ok) {
            await recordFailure(
              db,
              orderId,
              { ticket: 'kitchen', station_id: stationId, line_ids: lineIds },
              outcome.reason,
              first,
            );
            return outcome;
          }
          const current = (await readOrder(db, orderId)) ?? first;
          const now = clock();
          await db.batch(
            saveOrder(
              recordKitchenReprint(
                current,
                { station_id: stationId, line_ids: lineIds },
                { by: who.staffId, deviceId: who.deviceId, now },
              ),
              now,
            ),
          );
          notifyWrite();
          return { ok: true };
        },
      );
    },

    confirmSent: (orderId, stationId, lineIds, to) =>
      serially(async () => {
        requireSell(who);
        const db = await writable(database);
        const current = await readOrder(db, orderId);
        if (current === null) {
          throw new PosError('not_found', `order ${orderId} is not on this device`);
        }
        const now = clock();
        const actor = { by: who.staffId, deviceId: who.deviceId, now };
        const after = sendInRound(current, lineIds, stationId, actor);
        // #1130: lines sent anyway whose ticket did not come out count as this call's too.
        const owed = unprintedKitchenLines(current, stationId);
        if (after !== current || lineIds.some((id) => owed.has(id))) {
          // Only the lines this call marked: ones already sent or voided are not "rerouted".
          // #1725: a combo whose dish Cocina already has still owes this station its part.
          const unsent = new Set(
            (current.lines ?? [])
              .filter((l) => !partSent(current, l, stationId) || owed.has(l.id))
              .map((l) => l.id),
          );
          const marked = (after.lines ?? [])
            .filter((l) => unsent.has(l.id) && partSent(after, l, stationId) && l.void == null)
            .map((l) => l.id);
          const ids = lineIds.filter((lineId) => marked.includes(lineId));
          await db.batch(saveOrder(rerouted(after, stationId, ids, to, actor), now));
          notifyWrite();
        }
      }, [orderId]),

    rerouteKitchen: async (orderId, stationId, lineIds, to) => {
      requireSell(who);
      return printOne(
        orderId,
        async () => {
          const db = await writable(database);
          const first = await readOrder(db, orderId);
          if (first === null) {
            throw new PosError('not_found', `order ${orderId} is not on this device`);
          }
          const stations = await readStations(db);
          const station = stations.find((s) => s.id === stationId);
          const wanted = new Set(lineIds);
          // #1130: a line sent anyway because its printer failed may still go to another one.
          const unprinted = unprintedKitchenLines(first, stationId);
          const lines = (first.lines ?? []).filter(
            (line) =>
              wanted.has(line.id) &&
              // #1725: or a combo's part this station still owes (its drink at Barra).
              (!partSent(first, line, stationId) || unprinted.has(line.id)) &&
              line.void == null &&
              line.superseded_by == null &&
              // A ticket that came out whose save failed: the next send marks it, never reprints.
              !printedNotSaved.has(printedKey(orderId, stationId, line.id)),
          );
          if (station === undefined || lines.length === 0) {
            throw new PosError('nothing_to_send', `station ${stationId} has nothing to send`);
          }
          const context = await readTicketContext(db);
          if (context === null) {
            throw new PosError('device_not_ready', 'the device has no snapshot yet');
          }
          const now = clock();
          const ids = lines.map((line) => line.id);
          const job: PrintJob = {
            id: `${orderId}:${station.id}:${ids.join(',')}:reroute:${to.printerId}`,
            stationId: station.id,
            stationName: station.name,
            printerId: to.printerId,
            ticket: kitchenTicket({
              order: first,
              station,
              lines: partsAt(lines, station.id, stations),
              addition: (first.lines ?? []).some((line) => sentHere(first, line, stationId)),
              sentAt: new Date(now).toISOString(),
              context,
            }),
          };
          return { job, keep: { first, ids } };
        },
        async ({ first, ids }, outcome) => {
          const db = await writable(database);
          if (!outcome.ok) {
            await recordFailure(
              db,
              orderId,
              { ticket: 'kitchen', station_id: stationId, line_ids: ids },
              outcome.reason,
              first,
            );
            return outcome;
          }
          // The ticket is on paper: whatever fails below leaves the next tap or send to save
          // these lines without printing them again.
          for (const id of ids) printedNotSaved.set(printedKey(orderId, stationId, id), to);
          const current = (await readOrder(db, orderId)) ?? first;
          const at = clock();
          const actor = { by: who.staffId, deviceId: who.deviceId, now: at };
          const marked = sendInRound(current, ids, stationId, actor);
          await db.batch(saveOrder(rerouted(marked, stationId, ids, to, actor), at));
          notifyWrite();
          for (const id of ids) printedNotSaved.delete(printedKey(orderId, stationId, id));
          return { ok: true };
        },
      );
    },

    reprintUnsure: async (orderId, stationId, lineIds, to) => {
      requireSell(who);
      return printOne(
        orderId,
        async () => {
          const db = await writable(database);
          const first = await readOrder(db, orderId);
          if (first === null) {
            throw new PosError('not_found', `order ${orderId} is not on this device`);
          }
          const stations = await readStations(db);
          const station = stations.find((s) => s.id === stationId);
          const wanted = liveLineIds(first, lineIds);
          const unprinted = unprintedKitchenLines(first, stationId);
          const lines = (first.lines ?? []).filter(
            (line) =>
              wanted.has(line.id) &&
              (!partSent(first, line, stationId) || unprinted.has(line.id)) &&
              line.void == null,
          );
          if (station === undefined || lines.length === 0) {
            throw new PosError('nothing_sent', `station ${stationId} has nothing to copy`);
          }
          const context = await readTicketContext(db);
          if (context === null) {
            throw new PosError('device_not_ready', 'the device has no snapshot yet');
          }
          const now = clock();
          const copies = (first.events ?? []).filter(
            (e) => e.kind === 'reprinted' && e.data?.station_id === stationId,
          ).length;
          const job: PrintJob = {
            id: `${orderId}:${station.id}:${lines.map((l) => l.id).join(',')}:unsure:${String(now)}:${String(copies)}`,
            stationId: station.id,
            stationName: station.name,
            // The first went to another printer (#1038): the copy goes where it may be on paper.
            ...(to === undefined ? {} : { printerId: to.printerId }),
            ticket: {
              ...kitchenTicket({
                order: first,
                station,
                lines: partsAt(lines, station.id, stations),
                addition: (first.lines ?? []).some((line) => sentHere(first, line, stationId)),
                firstMayBeMissing: true,
                sentAt: new Date(now).toISOString(),
                context,
              }),
              copy: true,
            },
          };
          return { job, keep: { first, ids: lines.map((l) => l.id) } };
        },
        async ({ first, ids }, outcome) => {
          const db = await writable(database);
          if (!outcome.ok) {
            await recordFailure(
              db,
              orderId,
              { ticket: 'kitchen', station_id: stationId, line_ids: ids },
              outcome.reason,
              first,
            );
            return outcome;
          }
          const current = (await readOrder(db, orderId)) ?? first;
          const at = clock();
          const actor = { by: who.staffId, deviceId: who.deviceId, now: at };
          const marked = sendInRound(current, ids, stationId, actor);
          await db.batch(saveOrder(rerouted(marked, stationId, ids, to, actor), at));
          notifyWrite();
          return { ok: true };
        },
      );
    },

    holdDishes: (orderId, lineIds, held) =>
      selling(() => onOrder(orderId, (order, actor) => holdLines(order, lineIds, held, actor))),

    sendOrder: (orderId, only, onPrinting, which = 'ready') =>
      whileSending(orderId, async () => {
        requireSell(who);
        // #1725: a line is unsent while any of its parts is (a combo's drink at Barra goes on its
        // own); `unsentAt` says which stations still owe it.
        const unsentAt = (
          order: Order,
          line: OrderLine,
          stations: readonly Station[],
        ): string[] => {
          const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
          return unsentStationsOf(order, line, stations, fallback?.id ?? null);
        };
        // #1714: a plain Enviar never takes a dish "En espera"; "Enviar en espera" takes only those.
        // A combo part still owed (its line was sent: the hold is spent) goes with any Enviar.
        // #2170: a closed bill never sends a dish "En espera", whatever was asked (the guests paid
        // and left; the server flags one sent anyway, `held_on_closed_bill`).
        const picked = (order: Order, line: OrderLine) =>
          line.sent_at != null ||
          (order.status === 'closed' && line.held === true
            ? false
            : which === 'all' || (which === 'waiting') === (line.held === true));
        // TM-2129: the lines picked, by the ids they have after the reprice below.
        let onlyIds = only;
        const unsentOf = (order: Order, stations: readonly Station[]) =>
          ticketRows(order)
            .map((row) => row.line)
            .filter(
              (line) =>
                (line.sent_at == null || unsentAt(order, line, stations).length > 0) &&
                picked(order, line) &&
                (onlyIds === undefined || onlyIds.includes(line.id)),
            );
        const setup = await serially(async () => {
          const db = await writable(database);
          let first = await readOrder(db, orderId);
          if (first === null) {
            throw new PosError('not_found', `order ${orderId} is not on this device`);
          }
          // TM-2129: what goes to the kitchen goes at the menu's price now (this tablet's lines).
          // Never while a ticket of this order is at the printer, one on paper waits to be saved
          // as sent (#1038, saved below), or another Enviar of it is still going: those lines
          // keep their ids.
          if (
            first.status === 'open' &&
            (printing.get(orderId)?.size ?? 0) === 0 &&
            !onPaper(orderId) &&
            (sendingNow.get(orderId) ?? 0) <= 1
          ) {
            const before = first;
            const now = clock();
            // A line this Enviar sends never joins one it leaves behind (#1718), nor the other way.
            const sendsIt = (line: OrderLine) => only === undefined || only.includes(line.id);
            const fresh = await repricedOnDevice(
              db,
              before,
              who.deviceId,
              now,
              (twin, line) => sendsIt(twin) === sendsIt(line),
            );
            first = fresh.order;
            if (fresh.order !== before) {
              await db.batch(saveOrder(fresh.order, now));
              notifyWrite();
              priceNotices.say(orderId, fresh.changes);
              if (only !== undefined) onlyIds = only.map((id) => fresh.moved.get(id) ?? id);
            }
          }
          if (first.status !== 'open' && first.status !== 'closed') {
            throw new PosError('order_not_open', `order ${first.folio} is ${first.status}`);
          }
          const stations = await readStations(db);
          if (unsentOf(first, stations).length === 0) {
            // #1148: nothing to send, but a ticket that is on paper whose save failed is saved now.
            await settlePrinted(db, orderId);
            return null;
          }
          // A dish with no station is cooked: the first kitchen station, else the first one.
          const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
          if (fallback === undefined)
            throw new PosError('no_stations', 'the device has no station');
          const context = await readTicketContext(db);
          if (context === null) {
            throw new PosError('device_not_ready', 'the device has no snapshot yet');
          }
          // Only stations with something to send take a place in their lane.
          const wanted = new Set(
            unsentOf(first, stations).flatMap((line) => unsentAt(first, line, stations)),
          );
          // And only the lines unsent at the tap: a dish added while a ticket is out waits for the
          // next Enviar.
          const tapped = new Set(unsentOf(first, stations).map((line) => line.id));
          // #1261: one id for this "Enviar", on every line it sends, whatever the station.
          const roundId = uuidv7(clock());
          // A line a station could not confirm keeps this tap's round when it is sent later, also
          // by another tap (a line left from an earlier tap keeps that tap's round when that round
          // went out: `rememberTap`). #1361: judged here, from the order just read and with no wait
          // in between, so a first tap's save cannot land in a gap before it.
          const tap = { roundId, rounds: rememberTap(first, tapped, roundId) };
          return { stations, fallback, context, wanted, tapped, tap };
        });
        if (setup === null) return { sent: [], failed: [], unprinted: [] };
        const { stations, fallback, context, wanted, tapped, tap } = setup;
        {
          const result: SendResult = { sent: [], failed: [], unprinted: [] };
          let saveFailure: Error | undefined;
          const driver = printer();
          // The kitchen first: it is the slow one.
          const rank = { kitchen: 0, bar: 1, other: 2 };
          const inOrder = [...stations].sort((a, b) => rank[a.kind] - rank[b.kind]);
          // One station at a time, each in its own lane: the command chain is free while the
          // ticket is at the printer (#1038), and tickets of a station keep their order.
          try {
            for (const station of inOrder) {
              if (!wanted.has(station.id)) continue;
              await inStationLane(station.id, async () => {
                let release: () => void = () => undefined;
                const plan = await serially(async () => {
                  const db = await writable(database);
                  // Read at this station's turn: tickets ahead of it in the lane may have sent lines.
                  const first = await readOrder(db, orderId);
                  if (first === null) {
                    throw new PosError('not_found', `order ${orderId} is not on this device`);
                  }
                  if (first.status !== 'open' && first.status !== 'closed') {
                    throw new PosError('order_not_open', `order ${first.folio} is ${first.status}`);
                  }
                  const stationLines = unsentOf(first, stations).filter(
                    (line) =>
                      tapped.has(line.id) && unsentAt(first, line, stations).includes(station.id),
                  );
                  // #1649: a take-out for later: the dishes are marked sent (Cocina lists them under
                  // "Programados"), nothing prints now; this tablet prints them when it is time.
                  if (first.pickup_at != null && heldFromKitchen(first, stampedToServer(clock()))) {
                    if (stationLines.length === 0) return null;
                    const at = clock();
                    const marked = sendInRound(
                      first,
                      stationLines.map((line) => line.id),
                      station.id,
                      { by: who.staffId, deviceId: who.deviceId, now: at },
                      tap,
                    );
                    if (marked !== first) {
                      // Owed before the save: a crash between the two never leaves sent dishes with
                      // no ticket owed (an owed id of an order that was never saved is dropped as
                      // stale).
                      const before = new Set((first.events ?? []).map((e) => e.id));
                      addOwed(
                        (marked.events ?? [])
                          .filter((e) => e.kind === 'sent' && !before.has(e.id))
                          .map((e) => e.id),
                      );
                      await db.batch(saveOrder(marked, at));
                      notifyWrite();
                    }
                    result.sent.push({ stationName: station.name, lines: stationLines.length });
                    result.held = { text: scheduledText(marked, context.location.timezone) };
                    return null;
                  }
                  // Lines whose ticket came out on an earlier send whose save failed (#1038): they are
                  // marked sent without printing, and the new ticket (if any) leaves them out.
                  const onPaper = stationLines.filter((line) =>
                    printedNotSaved.has(printedKey(orderId, station.id, line.id)),
                  );
                  const lines = stationLines.filter((line) => !onPaper.includes(line));
                  // #1148: owed dishes that were on that ticket too, whose copy was never saved.
                  const owedOnPaper = [...unprintedKitchenLines(first, station.id)].filter(
                    (lineId) => printedNotSaved.has(printedKey(orderId, station.id, lineId)),
                  );
                  let current = first;
                  if (onPaper.length > 0 || owedOnPaper.length > 0) {
                    const at = clock();
                    const paperIds = [...onPaper.map((line) => line.id), ...owedOnPaper];
                    const marked = sendPrinted(
                      first,
                      station.id,
                      paperIds,
                      { by: who.staffId, deviceId: who.deviceId, now: at },
                      tap,
                    );
                    try {
                      if (marked !== first) {
                        await db.batch(saveOrder(marked, at));
                        notifyWrite();
                        current = marked;
                      }
                      for (const lineId of paperIds) {
                        printedNotSaved.delete(printedKey(orderId, station.id, lineId));
                      }
                      if (onPaper.length > 0) {
                        result.sent.push({ stationName: station.name, lines: onPaper.length });
                      }
                    } catch (failure) {
                      saveFailure ??=
                        failure instanceof Error ? failure : new Error(String(failure));
                    }
                  }
                  if (lines.length === 0) return null;
                  const now = clock();
                  // #1130: dishes of this station sent anyway earlier, whose ticket never came out,
                  // go on this ticket too, so nothing the kitchen never saw is lost.
                  const owedIds = unprintedKitchenLines(current, station.id);
                  const owed = (current.lines ?? []).filter(
                    (line) =>
                      owedIds.has(line.id) &&
                      // Already on paper from an earlier ticket whose save failed: never again.
                      !printedNotSaved.has(printedKey(orderId, station.id, line.id)) &&
                      line.sent_at != null &&
                      line.void == null &&
                      line.superseded_by == null &&
                      !lines.some((l) => l.id === line.id),
                  );
                  const onTicket = [...owed, ...lines];
                  // The same lines for the same station are the same job, so a driver that already
                  // printed it (and answered late) can tell a retry from a new ticket.
                  const jobId = `${orderId}:${station.id}:${onTicket.map((line) => line.id).join(',')}`;
                  const job: PrintJob = {
                    id: jobId,
                    stationId: station.id,
                    stationName: station.name,
                    ticket: kitchenTicket({
                      order: current,
                      station,
                      // #1725: each dish with only this station's part of it.
                      lines: partsAt(onTicket, station.id, stations),
                      // A dish with no station is cooked where the fallback is: it counts there too.
                      addition: (current.lines ?? []).some(
                        (line) =>
                          !onTicket.some((l) => l.id === line.id) &&
                          lineStationsOf(line, stations, fallback.id).includes(station.id) &&
                          partSent(current, line, station.id),
                      ),
                      sentAt: new Date(now).toISOString(),
                      context,
                      pickupClock: pickupClock(current, context.location.timezone),
                    }),
                  };
                  // From here until the save, other commands on this order wait (not other tables).
                  release = startPrinting(orderId);
                  return { job, lines, owed, current };
                });
                if (plan === null) return;
                try {
                  const { job, lines, owed, current: planned } = plan;
                  try {
                    onPrinting?.(station.name);
                  } catch {
                    // The button's words never stop a ticket.
                  }
                  const outcome: PrintOutcome = await driver.print(job);
                  await serially(async () => {
                    // The ticket is on paper: from here on, whatever fails below (even reading the
                    // order) leaves the next send to save these lines without printing them again.
                    if (outcome.ok) {
                      for (const line of [...owed, ...lines])
                        printedNotSaved.set(printedKey(orderId, station.id, line.id), null);
                    }
                    try {
                      const db = await writable(database);
                      const current = (await readOrder(db, orderId)) ?? planned;
                      const now = clock();
                      if (!outcome.ok) {
                        // Another printer is offered by the screen (`rerouteKitchen`, #1038).
                        const failure = {
                          stationId: station.id,
                          stationName: station.name,
                          reason: outcome.reason,
                          lineIds: [...owed, ...lines].map((line) => line.id),
                        };
                        // It may be on paper: the waiter is asked, nothing is marked (design 5.3).
                        if (outcome.reason === 'timeout') {
                          // A database error recording the failure must not stop the others: its
                          // lines stay unsent and the failure is still told to the person.
                          try {
                            await recordFailure(
                              db,
                              orderId,
                              {
                                ticket: 'kitchen',
                                station_id: station.id,
                                line_ids: failure.lineIds,
                              },
                              outcome.reason,
                              current,
                            );
                          } catch {
                            // Nothing to add: the lines are unsent, so the next send tries again.
                          }
                          result.failed.push(failure);
                          return;
                        }
                        // ERMO 2026-12-19 (#1130): send anyway. `sent_at` is set once, as for a
                        // ticket that came out. #1148: the `print_failed` and the "sent" are ONE
                        // save, so a dish is never sent without the event that says it is owed; a
                        // save that fails leaves the lines unsent and the next Enviar tries again.
                        const latest = (await readOrder(db, orderId)) ?? current;
                        const actor = { by: who.staffId, deviceId: who.deviceId, now };
                        const marked = sendInRound(
                          outcome.reason === 'no_printer'
                            ? latest
                            : recordPrintFailed(
                                latest,
                                {
                                  ticket: 'kitchen',
                                  station_id: station.id,
                                  line_ids: failure.lineIds,
                                  sent_anyway: true,
                                },
                                outcome.reason,
                                actor,
                              ),
                          failure.lineIds,
                          station.id,
                          actor,
                          tap,
                        );
                        if (marked !== latest) {
                          await db.batch(saveOrder(marked, now));
                          notifyWrite();
                        }
                        result.unprinted.push(failure);
                        return;
                      }
                      const actor = { by: who.staffId, deviceId: who.deviceId, now };
                      const sentNow = sendInRound(
                        current,
                        lines.map((line) => line.id),
                        station.id,
                        actor,
                        tap,
                      );
                      // The owed dishes came out with this ticket: they are no longer owed.
                      const after =
                        owed.length === 0
                          ? sentNow
                          : recordKitchenReprint(
                              sentNow,
                              { station_id: station.id, line_ids: owed.map((line) => line.id) },
                              actor,
                            );
                      if (after !== current) {
                        await db.batch(saveOrder(after, now));
                        notifyWrite();
                      }
                      for (const line of [...owed, ...lines])
                        printedNotSaved.delete(printedKey(orderId, station.id, line.id));
                      result.sent.push({ stationName: station.name, lines: lines.length });
                    } catch (failure) {
                      // #1195: a ticket that may be on paper is asked about even when the order could
                      // not be read or saved afterwards (its lines stay unsent).
                      if (
                        !outcome.ok &&
                        outcome.reason === 'timeout' &&
                        !result.failed.some((f) => f.stationId === station.id)
                      ) {
                        result.failed.push({
                          stationId: station.id,
                          stationName: station.name,
                          reason: outcome.reason,
                          lineIds: [...owed, ...lines].map((line) => line.id),
                        });
                      }
                      // Go on with the other stations; the failure is told at the end.
                      saveFailure ??=
                        failure instanceof Error ? failure : new Error(String(failure));
                    }
                  });
                } finally {
                  release();
                }
              });
            }
          } catch (failure) {
            // #1195: an order that closed (or went missing) between two stations is told with what
            // the earlier stations did, as a failed save is.
            const error = failure instanceof Error ? failure : new Error(String(failure));
            throw 'partial' in error ? error : Object.assign(error, { partial: result });
          }
          // #1148: what other stations already saved (sent without a ticket) goes with the error.
          if (saveFailure !== undefined) throw Object.assign(saveFailure, { partial: result });
          return result;
        }
      }),
  };
}

// Hooks ----------------------------------------------------------------------------------------

/** The commands for the person at the screen; null where there is no paired tablet. */
export function useOrderCommands(): OrderCommands | null {
  const context = usePosContext();
  return useMemo(
    () =>
      context === null
        ? null
        : createOrderCommands(
            localDb,
            context,
            stampNow,
            currentPrintDriver,
            context.payLink,
            localSync.syncNow,
          ),
    [context],
  );
}

/**
 * The device's own commands, for what the tablet does by itself with nobody logged in (the
 * scheduled kitchen tickets, #1649). It holds no permission and hands out only
 * `printHeldKitchenForDevice` and `saveHeldServedForDevice` (#1762).
 */
export function useDeviceOrderCommands(
  deviceId: string | null,
): Pick<OrderCommands, 'printHeldKitchenForDevice' | 'saveHeldServedForDevice'> | null {
  return useMemo(
    () =>
      deviceId === null
        ? null
        : createOrderCommands(
            localDb,
            { staffId: 'device', deviceId, folioPrefix: '', permissions: [] },
            stampNow,
            currentPrintDriver,
          ),
    [deviceId],
  );
}

/**
 * TM-2129: what the tablet does by itself after a pull brought a new menu: its unsent lines take
 * the menu's price (`repriceUnsent`). No person needs to be at the screen.
 */
export function repriceOnDevice(deviceId: string): Promise<number> {
  const device = { staffId: 'device', deviceId, folioPrefix: '', permissions: [] };
  return createOrderCommands(localDb, device, stampNow, currentPrintDriver).repriceUnsent();
}

/** Re-reads whenever a sync changed the local data or this device wrote an order. */
function useChanges(): string {
  const { changes } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  return `${String(changes)}:${String(writes)}`;
}

const EMPTY_CATALOG: Catalog = {
  sections: [],
  groups: {},
  weightItems: new Set(),
  topSellers: [],
};

export function useLocalCatalog(): { catalog: Catalog | null } {
  const { changes: synced, hasSnapshot } = useSyncState();
  // Also when this device marked a dish sold out (#1244): the tile shows it at once. Only marks
  // move this counter, not every order save.
  const writes = useSyncExternalStore(markWrites.subscribe, markWrites.getCount);
  const changes = `${String(synced)}:${String(writes)}`;
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  useEffect(() => {
    let stopped = false;
    void localDb()
      // The device holds another location's data (an emptying that failed): nothing to sell
      // until its own snapshot lands (#697).
      .then((db) => (hasSnapshot === false ? EMPTY_CATALOG : readCatalog(db)))
      .then(
        (next) => {
          if (!stopped) setCatalog(next);
        },
        () => {
          if (!stopped) setCatalog(EMPTY_CATALOG);
        },
      );
    return () => {
      stopped = true;
    };
  }, [changes, hasSnapshot]);
  return { catalog };
}

const NO_VOID_INFO: VoidInfo = {
  reasons: [],
  discountReasons: [],
  names: {},
  timeZone: null,
  quickNotes: [],
  seatsEnabled: false,
  offMenuPinAbove: OFF_MENU_PIN_ABOVE,
};

/** The void reasons of the settings and the names of the staff, from the local database. */
export function useVoidInfo(): VoidInfo {
  const { changes } = useSyncState();
  const [info, setInfo] = useState<VoidInfo>(NO_VOID_INFO);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(readVoidInfo)
      .then(
        (next) => {
          if (!stopped) setInfo(next);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, [changes]);
  return info;
}

/**
 * #1817: the take-outs paid before pickup that wait on Mesas ("Para llevar"), read again on a
 * change, oldest first.
 */
export function useAwaitingPickup(): Order[] {
  const changes = useChanges();
  const [orders, setOrders] = useState<Order[]>([]);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then((db) => readAwaitingPickup(db, onServerClock(Date.now())))
      .then(
        (found) => {
          if (!stopped) setOrders(found);
        },
        () => {
          if (!stopped) setOrders([]);
        },
      );
    return () => {
      stopped = true;
    };
  }, [changes]);
  return orders;
}

/** The checks closed in the last 7 days on this tablet's location (#727, TM-1844), read again on a change. */
export function useClosedChecks(): ClosedCheck[] {
  const changes = useChanges();
  const [checks, setChecks] = useState<ClosedCheck[]>([]);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then((db) => readClosedChecks(db, onServerClock(Date.now())))
      .then(
        (found) => {
          if (!stopped) setChecks(found);
        },
        () => {
          if (!stopped) setChecks([]);
        },
      );
    return () => {
      stopped = true;
    };
  }, [changes]);
  return checks;
}

export function useLocalOrder(orderId: string | null): { order: Order | null; loaded: boolean } {
  const changes = useChanges();
  // `id` is the order the state was read for: an order that was just made (the id changes from
  // null) is not loaded until its own read lands, never "loaded and missing" (#895).
  const [state, setState] = useState<{ order: Order | null; id: string | null }>({
    order: null,
    id: null,
  });
  useEffect(() => {
    if (orderId === null) {
      setState({ order: null, id: null });
      return undefined;
    }
    let stopped = false;
    void localDb()
      .then((db) => readOrder(db, orderId))
      .then(
        (order) => {
          if (!stopped) setState({ order, id: orderId });
        },
        () => {
          if (!stopped) setState({ order: null, id: orderId });
        },
      );
    return () => {
      stopped = true;
    };
  }, [orderId, changes]);
  // TM-1878: a read that lands while a pointer is pressed (a save, a pull) shows once the press
  // ends, so the lines never move between a tap's press and its release.
  const steady = useSteadyWhilePressed(state);
  return orderId === steady.id
    ? { order: steady.order, loaded: true }
    : { order: null, loaded: false };
}
