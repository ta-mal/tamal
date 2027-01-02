import {
  hasPermission,
  type MenuItem,
  type Order,
  type OrderLine,
  type Payment,
} from '@tamal/api-client';
import { orderDiscountBase } from '@tamal/money';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cameToNothing,
  canCloseAgain,
  closedOnDevice,
  failedVoidStations,
  cancelVoidedLineIds,
  hasUnsentDish,
  CENTER_PICK,
  PosError,
  voidWouldOverpay,
  wholeUnits,
} from '../../../local/orderDocs';
import { centerChecks } from '../../../local/regroup';
import { splitLocked } from '../../../local/splitDocs';
import { freeReason } from '../../../local/closeAtZero';
import {
  useLocalCatalog,
  useLocalOrder,
  useOrderCommands,
  useVoidInfo,
} from '../../../local/orderStore';
import { onHold } from '../../../local/lineHold';
import { canQuickVoid, QUICK_VOID_UI_MS } from '../../../local/quickVoid';
import { heldFromKitchen } from '../../../local/pickup';
import { activeQrCheckouts } from '../../../local/qrPay';
import { stampNow, toTabletClock } from '../../../local/serverClock';
import { screenOnline } from '../../../local/screenOnline';
import { soldOutSentLines } from '../../../local/soldOutSent';
import { screenReaches, useScreensVersion } from '../../../local/stationScreens';
import { hasSeenFloor, peekFloorOrder, useLocalFloor, useSyncState } from '../../../local/store';
import { sendPending } from './sendPending';
import { useStations } from '../../../local/useStations';
import { owedPartsOf } from '../../../local/comboParts';
import { lineOrigins } from '../../../local/lineOrigins';
import { useJoinedBills } from '../../../local/useJoinedBills';
import { lastTickets, lastVoidTickets, roundTickets } from './lastTickets';
import { closedElsewhereText, otherBillTarget } from './closedElsewhere';
import { lostUnderSheetBody, moneyKeptOn } from './lostUnderSheet';
import { noteWhere } from '../../../pin/resume';
import { formatCentavos, S } from '../../../strings';
import { walkoutOffered } from '../../../local/walkout';
import { WalkoutSheet } from './WalkoutSheet';
import { ClosedNotice, PaySheet } from '../pay/PaySheet';
import { usePosContext } from '../PosContext';
import { PaymentsStrip, paymentLabel } from './PaymentsStrip';
import { ChecksStrip, ChecksStripSpace, isSplit, splitWords } from './ChecksStrip';
import { CancelOrderSheet } from './CancelOrderSheet';
import { DiscountSheet } from './DiscountSheet';
import { orderBase, totalWith } from './discount';
import { OrderSameSheet } from './OrderSameSheet';
import { ReopenSheet } from './ReopenSheet';
import { askSame } from './sameNotice';
import { RefundSheet } from './RefundSheet';
import { WholeRefundSheet } from './WholeRefundSheet';
import { standingFixOf } from '../../../local/changeFix';
import { FixChangeSheet } from './FixChangeSheet';
import { useNow } from '../floor/FloorScreen';
import { readyLineIdsOf } from '../floor/kitchenWait';
import { useKitchenStaff } from '../../../local/useKitchen';
import { QrNotes } from './QrNotes';
import { RefundQrSheet } from './RefundQrSheet';
import { useQrRefunds } from './useQrRefunds';
import { ReversePaymentSheet } from './ReversePaymentSheet';
import { useTipPaidOut } from './useTipPaidOut';
import { SplitSheet } from './SplitSheet';
import { VoidSheet } from './VoidSheet';
import { RemakeSheet } from './RemakeSheet';
import { useChangeExtras } from './useChangeExtras';
import { messageOf, type OrderTarget, type SentReroute, useOrderActions } from '../useOrderActions';
import { releasedOn, releasedOverALine, undoDishes } from '../../../local/release';
import { orderTitle } from '../orders';
import type { ReleasedNotice } from '../ReleasedToast';
import { AddedToast, type AddedNotice } from './AddedToast';
import { JoinedToast, type JoinedNotice } from './JoinedToast';
import { checkPickable, newDishCheck, seatHome } from '../../../local/activeCheck';
import { rowWhere } from './checkNames';
import { repeatNotice } from './rounds';
import { useAddedNotice } from './useAddedNotice';
import { ItemSheet, type ItemSheetTarget } from './ItemSheet';
import {
  counts,
  pieces,
  ticketRows,
  unsentByItem,
  unsentRows,
  voidedRows,
  wholeQty,
} from './lines';
import { leaveAsks, othersDrafts } from './leaveUnsent';
import { usePrintConfig, useStationPrints } from '../../../print/service';
import { sendTargets } from '../stationNames';
import { RerouteOffer } from './RerouteOffer';
import { BillSheet } from './BillSheet';
import { ClosedFactura } from './ClosedFactura';
import { LeaveSheet, PayUnsentSheet, UnsureSheet } from './SendSheets';
import { usePayAsk } from './usePayAsk';
import { ChangeMethodSheet } from './ChangeMethodSheet';
import { ClosedBill } from './ClosedBill';
import { MenuPane } from './MenuPane';
import { OffMenuSheet } from './OffMenuSheet';
import { offMenuItemOf } from './menu';
import { pesosText } from '../pay/pesos';
import type { OffMenuChoice } from './offMenu';
import { isAvailable } from './menu';
import { type ReplacementInput, sentReplacement, swapOptions } from './swap';
import { rulesOf } from './modifiers';
import { quickNotesOf } from './quickNotes';
import { canNarrow, narrowNote as narrowUnitNote, unitsOf, wholeQuick } from './unitNote';
import { SeatStrip } from './SeatStrip';
import { GuestChips } from './GuestChips';
import { OrderHeader } from './OrderHeader';
import { typedAllergies } from './allergy';
import { TableAllergyButton, tableAllergyText } from './TableAllergy';
import { useOnReselect } from '../../../shell/reselect';
import { SCREEN, useBackAnswer } from '../../../shell/backGesture';
import { OrderTwoBills } from './OrderTwoBills';
import { JoinNotice, useJoinNotice, useSentTwiceWatch } from '../floor/JoinNotice';
import { PriceNotice, usePriceNotice } from './PriceNotice'; // TM-2129
import { OrderSyncNote } from '../../../shell/OrderSyncNote';
import { useAutoJoin } from '../floor/useJoinBills';
import { useArrivingOrder } from './useArrivingOrder';
import { joinMarksOf } from '../floor/otherJoins';
import { appsFor } from '../../../local/deliveryApps';
import { NameSheet } from './NameSheet';
import { useGuests } from './useGuests';
import { GuestsSheet } from './GuestsSheet';
import { TableNoteSheet } from './TableNoteSheet';
import { useTableNote } from './useTableNote';
import { useOrderName } from './useOrderName';
import { PickupBar } from './PickupBar';
import { usePickup } from './usePickup';
import { ReopenBand } from './ReopenBand';
import { latestReopenTrail } from './reopenTrail';
import { sheetAddMerges } from './sheetMerge';
import { droppableSoldOut } from './soldOutDrop';
import { heldAtPay } from './heldPay';
import { Ticket, useTablet } from './Ticket';
import { TransferSheet } from './TransferSheet';
import '../floor.css';
import '../order.css';
import '../orderTablet.css';
import '../orderFit.css';
import '../orderPhone.css';
import '../orderName.css';
import '../orderStrip.css';
import '../orderShort.css';
import './orderSoldOut.css';
import './lineHold.css';
import '../orderSheetLines.css';

interface OrderScreenProps {
  /** An order to continue, or the table that gets one with its first dish. */
  target: OrderTarget;
  headingLevel: 1 | 2;
  onLeave: () => void;
  /**
   * An "Enviar" went out whole (design 5.3): back to Mesas, with a toast saying where it went
   * and a way back to this order. Left out, the order stays on screen.
   */
  onSent?: (done: {
    orderId: string;
    title: string;
    stations: string[];
    /** Tickets that came out at another printer: the toast names it (#1070). */
    rerouted: SentReroute[];
    /** #1649: a take-out for later: what the toast says in place of "enviado a ..." (scheduled). */
    scheduled?: string;
  }) => void;
  /** D32: "Abrir otra cuenta en Mesa N" after another device closed this check. */
  onOpenAnother?: (target: OrderTarget) => void;
  /**
   * #1922 (proposed, "liberar-mesa"): the last dish taken off here freed the table. The screen
   * becomes the free table again, with "Mesa 5 liberada · Deshacer".
   */
  onReleased?: (notice: ReleasedNotice) => void;
  /**
   * #1854: "Cerrar cuenta · $0.00" closed the bill: back to Mesas with a toast that says so and
   * why ("Quedó como Comida de personal."). Left out, the screen shows the closed bill.
   */
  onClosedAtZero?: (done: { orderId: string; text: string }) => void;
  /**
   * #1994: "Se fue sin pagar" closed the bill: back to Mesas with a toast that says so and what
   * was recorded. Left out, the screen shows the closed bill.
   */
  onWalkedOut?: (done: { orderId: string; text: string }) => void;
}

/**
 * #1903: the void of a sent dish that ran out comes with "Se acabó" (`out_of_stock`, the starter
 * reason every restaurant gets; a location without it picks its own) and "No, no se preparó".
 */
const SOLD_OUT_VOID = { reasonCode: 'out_of_stock', prepared: false };

/**
 * What the seat chooser needs: the guests of the order (before the order exists, the guests
 * the waiter typed when opening the table) and the seats its lines use.
 */
function seatsOf(
  order: Order | null,
  target: OrderTarget,
  current: number | null,
): { guests: number | null; used: number[]; current: number | null } {
  const used = (order?.lines ?? [])
    .filter(counts)
    .map((line) => line.seat)
    .filter((seat): seat is number => seat != null);
  return { guests: order?.guests ?? target.guests ?? null, used, current };
}

/**
 * An order (#165): the menu on one side, its ticket on the other. It reads the order and the
 * menu from the local database and changes the order only through the order commands, so it
 * is the same with no network and no change waits for one. No order exists until the first
 * dish is added, so a table opened and left stays free.
 *
 * "Enviar" (#166) sends what nobody sent to its stations; payment has no buttons yet.
 */
export function OrderScreen({
  target,
  headingLevel,
  onLeave,
  onSent,
  onOpenAnother,
  onReleased,
  onClosedAtZero,
  onWalkedOut,
}: OrderScreenProps) {
  const [orderId, setOrderId] = useState(target.orderId);
  // TM-2147: the order this screen took from another tablet before any dish of its own.
  const [adoptedId, setAdoptedId] = useState<string | null>(null);
  const { order, loaded } = useLocalOrder(orderId);
  // #1621: after a join of another table, which table each dish came from.
  const joinedBills = useJoinedBills(order);
  const origins = useMemo(
    () => (order === null ? null : lineOrigins(order, joinedBills)),
    [order, joinedBills],
  );
  // D27: an idle lock returns the same person to this order, also one made from a free table.
  useEffect(() => {
    noteWhere({ order: { ...target, orderId, pay: false, split: false, reopenToPay: false } });
  }, [target, orderId]);
  const { catalog } = useLocalCatalog();
  const [sheet, setSheet] = useState<ItemSheetTarget | null>(null);
  // #1930: the sheet of a dish the menu does not have: what was typed, or the line being changed.
  const [offMenuAsk, setOffMenuAsk] = useState<{
    typed: string;
    editing?: { rowKey: string; line: OrderLine };
  } | null>(null);
  const [soldOut, setSoldOut] = useState<string | null>(null);
  const [joined, setJoined] = useState<JoinedNotice | null>(null);
  const clearJoined = useCallback(() => {
    setJoined(null);
  }, []);
  const [paying, setPaying] = useState(target.pay === true);
  const [splitting, setSplitting] = useState(target.split === true);
  const [voiding, setVoiding] = useState<OrderLine | null>(null);
  // #2049: a line whose "Cambiar por otro" was refused (its send has not reached the server, or
  // the window closed): its void sheet opens on today's flow, not the quick one.
  const [quickClosed, setQuickClosed] = useState<string | null>(null);
  // #2049: "Cambiar por otro" opens the menu at the voided dish's category.
  const [menuAt, setMenuAt] = useState<{ itemId: string; nonce: number } | null>(null);
  // #1597: the sent dish being remade.
  const [remaking, setRemaking] = useState<OrderLine | null>(null);
  // #169: the dish (or null: the whole order) the discount sheet is open on.
  // TM-2111: `widen`, "Pedir PIN para ampliar" on a whole-bill percent held at its pesos.
  const [discounting, setDiscounting] = useState<{
    line: OrderLine | null;
    widen?: boolean;
  } | null>(null);
  // #2168: "Cobrar" from Entregar's question: the closed bag is reopened first, then Cobrar opens
  // as soon as the bill is open (at once if another tablet already reopened it).
  const payAfterReopen = useRef(target.reopenToPay === true);
  const [reopening, setReopening] = useState(target.reopenToPay === true);
  const loadedStatus = order?.status;
  useEffect(() => {
    if (!payAfterReopen.current || loadedStatus === undefined) return;
    if (loadedStatus === 'cancelled') {
      payAfterReopen.current = false;
      setReopening(false);
    }
    if (loadedStatus !== 'open') return;
    payAfterReopen.current = false;
    setReopening(false);
    setPaying(true);
  }, [loadedStatus]);
  // TM-1844: "Pedir lo mismo" is choosing the table the closed bill's dishes go to.
  const [orderingSame, setOrderingSame] = useState(false);
  // #1679: "Devolver un platillo" open on a closed account
  const [refundingDish, setRefundingDish] = useState(false);
  const [refundingWhole, setRefundingWhole] = useState(false);
  // #1829: the closed account's payment whose method is being changed
  const [changingMethod, setChangingMethod] = useState<Payment | null>(null);
  // #1810: "Corregir cambio" open on a cash payment of a closed account
  const [fixingChange, setFixingChange] = useState<Payment | null>(null);
  const [transferring, setTransferring] = useState(false);
  // #1259: the join sheet was opened from the "Unir" band: it starts on "Unir cuentas".
  const [fromBand, setFromBand] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  // #1994: "Se fue sin pagar" open
  const [walkingOut, setWalkingOut] = useState(false);
  const { floor, failed: floorFailed } = useLocalFloor();
  // #1348: "Mover o unir" tapped before this screen's floor read answered, and the read failed:
  // no sheet will ever open, so the tap is let go instead of leaving the screen "busy".
  // `transferring` is a dependency: a second tap after the failure is let go again.
  useEffect(() => {
    if (transferring && floorFailed && floor === null) {
      setTransferring(false);
      setFromBand(false);
    }
  }, [transferring, floorFailed, floor]);
  const [reversing, setReversing] = useState<Payment | null>(null);
  // #880: the QR payment a manager is refunding, and the ones whose refund was already asked.
  const [refunding, setRefunding] = useState<Payment | null>(null);
  const refunds = useQrRefunds(order);
  // #1592: a payment being reversed whose tip a cashier already paid a waiter
  const tipPaidOut = useTipPaidOut(order, reversing?.id ?? null);
  // TM-1895: no internet or unsent changes: the ticket never says "Todo enviado".
  const syncState = useSyncState();
  const pending = sendPending(syncState, stampNow());
  const now = useNow();
  const [closeFailed, setCloseFailed] = useState<string | null>(null);
  // #1854: why "Cerrar cuenta · $0.00" did not close, on the ticket.
  const [zeroFailed, setZeroFailed] = useState<string | null>(null);
  const commands = useOrderCommands();
  // An order that closed while this screen was on it (a payment, or the last dish taken off
  // after a part payment) gets its kitchen ticket and receipt here; one opened closed does not.
  const sawOpen = useRef(false);
  if (order?.status === 'open') sawOpen.current = true;
  const pos = usePosContext();
  // Only the tablet that made the close prints: a close that arrives from another tablet's sync
  // was printed there.
  const closedHere = order != null && sawOpen.current && closedOnDevice(order, pos?.deviceId);
  // #1922: the last dish this screen took off freed the table (a release of this tablet's, of a
  // bill the screen saw open): it turns into the free table again, with Deshacer.
  const releasedHere = order !== null && sawOpen.current ? releasedOn(order, pos?.deviceId) : null;
  const paidHere = useRef(false);
  // The order as this screen last saw it open (#1128).
  const lastOpen = useRef<Order | null>(null);
  if (order?.status === 'open') lastOpen.current = order;
  // A reopened check that is paid in full and owes nothing can be closed again (#727).
  const closable =
    order != null &&
    canCloseAgain(order, {
      by: pos?.staffId ?? '',
      deviceId: pos?.deviceId ?? '',
      now: Date.now(),
    });
  const voidInfo = useVoidInfo();
  const reopenTrail = useMemo(
    () => (order === null ? null : latestReopenTrail(order, voidInfo.names)),
    [order, voidInfo.names],
  );
  const reasonLabels = useMemo(
    () => Object.fromEntries(voidInfo.reasons.map((r) => [r.code, r.label])),
    [voidInfo.reasons],
  );

  const discountLabels = useMemo(
    () => Object.fromEntries(voidInfo.discountReasons.map((r) => [r.code, r.label])),
    [voidInfo.discountReasons],
  );

  const printing = usePrintConfig();

  // A weight comes back from the server as "2", not "2.000": the dish says it is kilos.
  // Archived dishes are in the set too. Only an old line (no `sold_by_weight`) still asks it (#760).
  const weightItems = catalog?.weightItems;
  // Said once the send went out whole; the title is "Mesa 7" (design 5.3).
  const titleRef = useRef('');
  const orderIdRef = useRef<string | null>(null);
  orderIdRef.current = orderId;
  const guestState = useGuests(target, order, adoptedId);
  // #1246: the optional name of an order with no table.
  const nameState = useOrderName(guestState.target, order);
  const [naming, setNaming] = useState(false);
  // #1883: "Nota de mesa", the note of a table's order.
  const tableNoteState = useTableNote(nameState.target, order);
  const [notingTable, setNotingTable] = useState(false);
  // TM-2172: the guests sheet, reopened from the folded title after the first send.
  const [guestsOpen, setGuestsOpen] = useState(false);
  // #1649: "¿Para cuándo?" of a take-out.
  const pickupState = usePickup(nameState.target, order);
  // #1194: set while "Enviar y cobrar" waits for its send: the pay sheet follows, not Mesas.
  const payAfterSend = useRef(false);
  const actions = useOrderActions(
    tableNoteState.target,
    order,
    setOrderId,
    weightItems,
    (names, rerouted, scheduled) => {
      if (payAfterSend.current) return;
      if (onSent === undefined || orderIdRef.current === null) return;
      onSent({
        orderId: orderIdRef.current,
        title: titleRef.current,
        stations: names,
        rerouted,
        ...(scheduled === undefined ? {} : { scheduled }),
      });
    },
  );
  // #1922: told once nothing this screen asked is still saving. A dish tapped while the trash was
  // saving goes on a new bill of the table (`add`), and the screen follows it there: turning
  // into the free table first would hide that bill and invite the same dish again.
  const { saving } = actions;
  useEffect(() => {
    if (saving || releasedHere === null || order?.table_id == null) return;
    onReleased?.({
      title: orderTitle(order),
      tableId: order.table_id,
      tableLabel: order.table_label ?? null,
      dishes: undoDishes(order, releasedHere),
    });
  }, [saving, releasedHere, order, onReleased]);
  const stations = useStations();
  // #1916: the sent dishes the kitchen marked done, read as the Mesas tile reads them.
  const kitchenStaff = useKitchenStaff();
  const readyLines = useMemo(
    () =>
      order === null
        ? new Set<string>()
        : readyLineIdsOf([order], now, { stations, kitchen: kitchenStaff }),
    [order, now, stations, kitchenStaff],
  );
  // #1854: "Cerrar cuenta · $0.00": one tap, no payment, back to Mesas with a toast naming why
  // the bill was free (the reason of its discount: "Comida de personal").
  const closeAtZeroNow = () => {
    if (commands === null || order === null) return;
    setZeroFailed(null);
    const code = freeReason(order);
    const reason = code === null ? null : (discountLabels[code] ?? null);
    const title = titleRef.current;
    commands
      .closeAtZero(order.id)
      .then((closed) => {
        if (onClosedAtZero === undefined) return;
        onClosedAtZero({
          orderId: closed.id,
          text: S.pos.ticket.closedAtZeroToast(title, reason),
        });
      })
      .catch((failure: unknown) => {
        setZeroFailed(messageOf(failure));
      });
  };
  // Send only some (design 5.3): the dishes the waiter holds back stay unsent. #1714: the hold is
  // the line's own (`held`), saved with the order, so it is there when the table is opened again.
  const { hold } = actions;
  // Leaving with dishes unsent asks once (design 5.3).
  const [leaving, setLeaving] = useState(false);
  // #1131: "Cuenta" opens the bill on screen (the whole order, or one check of a split) and
  // prints it too when a printer is there.
  const [billing, setBilling] = useState<{ check?: { id: string; seq: number } } | null>(null);
  const reprints = useMemo(() => lastTickets(order, stations), [order, stations]);
  // TM-2272: the tickets of one round, for the ⋯ of its header.
  const roundReprints = useCallback(
    (lineIds: readonly string[]) => roundTickets(order, stations, lineIds),
    [order, stations],
  );
  const voidReprints = useMemo(() => lastVoidTickets(order, stations), [order, stations]);
  // #1036: stations whose cancellation ticket of a whole-check cancel did not come out.
  const [cancelUnprinted, setCancelUnprinted] = useState<string | null>(null);
  const rows = useMemo(
    () => (order === null ? [] : ticketRows(order, weightItems)),
    [order, weightItems],
  );
  const voided = useMemo(() => (order === null ? [] : voidedRows(order)), [order]);
  const unsent = useMemo(() => unsentByItem(rows), [rows]);
  // #1714: the unsent rows "En espera": Enviar leaves them, "Enviar en espera" sends them.
  const held = useMemo(
    () =>
      new Set(
        unsentRows(rows)
          .filter((row) => onHold(row.line))
          .map((row) => row.key),
      ),
    [rows],
  );
  // #1714: the opposite of what the circle showed; a quick second tap flips the first (the hook).
  const toggleHold = useCallback(
    (rowKey: string) => {
      hold(rowKey, held.has(rowKey));
    },
    [hold, held],
  );
  // #1623: the unsent rows whose dish ran out (live: the menu follows the availability pushes).
  const soldOutKeys = useMemo(() => {
    const byId = new Map(
      (catalog?.sections ?? []).flatMap((s) => s.items.map((item) => [item.id, item] as const)),
    );
    return new Set(
      unsentRows(rows)
        .filter((row) => {
          const item = byId.get(row.line.menu_item_id);
          return item !== undefined && !isAvailable(item);
        })
        .map((row) => row.key),
    );
  }, [rows, catalog]);
  // #1626: "N platillos sin enviar" counts only what can go: a sold-out dish is never sent, so
  // the leave question names it apart (`leaveSoldOut`).
  // #1725: a sent combo whose part a station still owes (its drink's ticket timed out at Barra).
  const owedParts = useMemo(() => owedPartsOf(order, stations), [order, stations]);
  // Counted in plates, as the rest of Enviar's count (a combo of 3 is 3).
  const owedCount = useMemo(
    () => pieces(rows.filter((row) => owedParts.some((owed) => owed.line.id === row.line.id))),
    [rows, owedParts],
  );
  const unsentCount = useMemo(
    () => pieces(unsentRows(rows).filter((row) => !soldOutKeys.has(row.key))) + owedCount,
    [rows, soldOutKeys, owedCount],
  );
  // #1714: the dishes a plain "Enviar" sends, nobody chose to hold them; with none, the button is
  // "Enviar en espera" (Cobrar and Cuenta still count the held ones: `unsentCount`).
  // #1725: a combo part still owed goes with a plain Enviar too (its line was sent: no hold).
  const readyCount = useMemo(
    () =>
      pieces(unsentRows(rows).filter((row) => !soldOutKeys.has(row.key) && !held.has(row.key))) +
      owedCount,
    [rows, soldOutKeys, held, owedCount],
  );
  // #1718: leaving asks only about her own unsent dishes on a table she does not hold: another
  // waiter's draft (sold-out ones too) stays unsent for whoever holds it (Cobrar and Cuenta still
  // count it). #1714: dishes "En espera" were held on purpose and never ask either.
  const othersKeys = useMemo(
    () => othersDrafts(unsentRows(rows), order, pos?.staffId ?? null),
    [rows, order, pos?.staffId],
  );
  const leaveCount = useMemo(
    () =>
      // #1725: a combo part still owed is asked about too, unless another waiter's draft is here.
      leaveAsks({
        mine: pieces(
          unsentRows(rows).filter(
            (row) => !soldOutKeys.has(row.key) && !othersKeys.has(row.key) && !held.has(row.key),
          ),
        ),
        owed: owedCount,
        others: othersKeys.size,
      }),
    [rows, soldOutKeys, othersKeys, held, owedCount],
  );
  const leaveSoldOut = useMemo(
    () =>
      pieces(
        unsentRows(rows).filter((row) => soldOutKeys.has(row.key) && !othersKeys.has(row.key)),
      ),
    [rows, soldOutKeys, othersKeys],
  );
  // #1626: what Cobrar and Cuenta take off: each sold-out dish whose removal a payment does not
  // refuse (`droppableSoldOut`); the others stay, as charged, so the cashier is never kept on the
  // order by a removal that cannot save.
  const droppableKeys = useMemo(
    () =>
      order === null || soldOutKeys.size === 0
        ? new Set<string>()
        : droppableSoldOut(
            order,
            unsentRows(rows).filter((row) => soldOutKeys.has(row.key)),
          ),
    [order, rows, soldOutKeys],
  );
  const droppableCount = useMemo(
    () => pieces(unsentRows(rows).filter((row) => droppableKeys.has(row.key))),
    [rows, droppableKeys],
  );
  // #2170: the dishes "En espera" Cobrar and Cuenta name, when this payment can close the bill.
  const heldPay = useMemo(
    () => heldAtPay(order, unsentRows(rows), held, soldOutKeys, droppableKeys),
    [order, rows, held, soldOutKeys, droppableKeys],
  );
  const heldPayCount = useMemo(() => pieces(heldPay.rows), [heldPay]);
  const heldPayAmount = useMemo(
    () => heldPay.rows.reduce((sum, row) => sum + row.line.amounts.net, 0),
    [heldPay],
  );
  // #1623: the row "Cambiar" was tapped on; the next dish tapped on the menu takes its place.
  const [swapping, setSwapping] = useState<string | null>(null);
  // #1903: the sent dish "Cambiar" was tapped on; the next dish tapped on the menu replaces it.
  const [swappingSent, setSwappingSent] = useState<OrderLine | null>(null);
  // #1903: the void sheet is open from "Quitar" or "Cambiar" on a sent dish that ran out.
  const [voidOut, setVoidOut] = useState(false);
  // #1903: the dish picked to replace it, added only once the old one's void stands. A ref, read
  // after the void's await: a sheet closed meanwhile has dropped it, so nothing is added.
  // TODO: #1919 say so when a sheet closed mid-void drops it, and clear the sheet with the session.
  const pendingSwap = useRef<{ item: MenuItem; chosen: ReplacementInput } | null>(null);
  /** Forgets the replacement waiting on a void; a manager's price key it held is zeroed. */
  const dropPending = useCallback(() => {
    pendingSwap.current?.chosen.priceApproval?.keys.proofKey.fill(0);
    pendingSwap.current = null;
  }, []);
  // Nor does it outlive the screen, or the person (the void sheet goes with the session).
  useEffect(() => {
    if (pos === null) dropPending();
  }, [pos, dropPending]);
  useEffect(() => dropPending, [dropPending]);
  const swapName =
    swappingSent !== null
      ? swappingSent.name
      : swapping === null
        ? null
        : (unsentRows(rows).find((row) => row.key === swapping)?.line.name ?? null);
  // #1903: the sent dishes that ran out before the kitchen finished them (live, like the
  // unsent ones above: the menu follows the availability pulls).
  const soldOutSent = useMemo(() => {
    if (order === null || catalog === null) return new Set<string>();
    const out = new Set(
      catalog.sections.flatMap((s) =>
        s.items.filter((item) => !isAvailable(item)).map((i) => i.id),
      ),
    );
    return new Set(soldOutSentLines(order, out, floor?.kitchen).map((line) => line.id));
  }, [order, catalog, floor?.kitchen]);
  const swapSent = useCallback((line: OrderLine) => {
    setSwapping(null);
    setSwappingSent(line);
  }, []);
  const dropSent = useCallback(
    (line: OrderLine) => {
      // "Quitar" after "Cambiar" ends the swap: no dish waits on this void.
      setSwappingSent(null);
      dropPending();
      setVoidOut(true);
      setVoiding(line);
    },
    [dropPending],
  );
  // #1330: "Volver" while a send is still out waits for it; and a question that was up when the
  // last dish went out is never left asking about "0 platillos": the screen leaves instead.
  const [leaveAfter, setLeaveAfter] = useState(false);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  // #1362: "Volver" while the first dish is still being saved waits for the order to be read
  // back: the guests tapped meanwhile are held until then, and leaving first would drop them.
  // The save of the dish ends before the order is read back: both gaps count as opening.
  const opening = order === null && (actions.saving || (orderId !== null && !loaded));
  const [backWhenRead, setBackWhenRead] = useState(false);
  useEffect(() => {
    if (backWhenRead && !opening) {
      setBackWhenRead(false);
      if (order?.status === 'open' && canSell && leaveCount > 0) setLeaving(true);
      else leave.current();
      return;
    }
    if (leaving && leaveCount === 0) {
      setLeaving(false);
      leave.current();
    } else if (leaveAfter && !actions.sending) {
      setLeaveAfter(false);
      if (leaveCount === 0) leave.current();
      else setLeaving(true);
    }
  }, [leaving, leaveAfter, leaveCount, actions.sending, backWhenRead, opening]);
  // #1714: a hold is the line's own fact and a join's copy keeps it, so a join no longer waits
  // while a dish is held (#1259 paused it while the hold lived only on this screen).
  // TM-1451: where "Enviar" goes: the unsent dishes not held back; with only dishes "En espera"
  // left, the button is "Enviar en espera" and they go.
  const printsAt = useStationPrints();
  // TM-2116: a station that reads on its Cocina screen, with a screen there, is not "Sin
  // impresora": the line says where it goes, as with a printer.
  const screens = useScreensVersion();
  const sendTo = useMemo(() => {
    const online = screenOnline();
    const reaches = (id: string) =>
      printsAt(id) ||
      screenReaches(
        stations.find((s) => s.id === id),
        online,
      );
    const unsent = unsentRows(rows).filter((row) => !soldOutKeys.has(row.key));
    const ready = unsent.filter((row) => !held.has(row.key));
    const going = ready.length > 0 ? ready : unsent;
    return sendTargets(
      [
        ...going.map((row) => row.line),
        // #1725: only the stations a sent combo still owes its part.
        ...owedParts.flatMap((owed) => owed.stations.map((at) => ({ station_id: at }))),
      ],
      stations,
      reaches,
    );
  }, [rows, held, soldOutKeys, stations, printsAt, owedParts, screens]);
  const canSell = pos !== null && hasPermission(pos.permissions, 'pos.sell');
  // #1649 with #1673: no "Rehacer" while a take-out for later is held from the kitchen: no ticket
  // of the dish is there yet, so a REHACER would "replace" nothing and the dish would be cooked
  // twice at the fire time. It comes back once the hold ends ("Mandar ya" or the time).
  const heldNow = order !== null && heldFromKitchen(order, now); // `useNow`: the server's clock
  const canRemake = canSell && !heldNow;
  // #1649 with #1679: nor "Devolver un platillo" on a held take-out paid ahead: its dishes were
  // never cooked, the held ticket would still print them, and a refund keeps the kitchen's cost.
  // "Reabrir cuenta" then "Anular" takes an uncooked dish off.
  // #1201: the seat strip (only when the location turned seats on). The seat tapped on it is the
  // seat of every dish added until another is tapped: no extra tap per dish.
  const [pickedSeat, setPickedSeat] = useState<number | null>(null);
  // #1306: seats are the chairs of a table; a takeout or a quick sale has none, so no strip.
  const hasTable = order === null ? target.tableId != null : order.table_id != null;
  const seatStrip =
    voidInfo.seatsEnabled && canSell && hasTable && (order === null || order.status === 'open');
  const seatNow = seatStrip ? pickedSeat : null;
  // #1737 "cuenta-activa": after a split by dish, the check tapped on the Cuentas strip, per order;
  // every dish added goes there until another is tapped. Lit: that one, else the first open one.
  const [pickedChecks, setPickedChecks] = useState<Readonly<Record<string, string>>>({});
  // #2018 (proposed, recommended default, waiter loop r103): "Al centro" is a pick too: the next
  // dishes with no seat are shared by the checks with no cobro. With seats on, tapping the seat
  // strip's "Mesa" chip ("Toda la mesa, sin asiento") picks it; after a cobro it is also where a
  // dish with no seat goes until a check or a seat is tapped. Before any cobro the lit check stays
  // the default (#1737).
  const rawPick = order === null ? undefined : pickedChecks[order.id];
  const wantsCenter =
    rawPick === CENTER_PICK ||
    (rawPick === undefined &&
      seatStrip &&
      seatNow === null &&
      order !== null &&
      splitLocked(order));
  const activeCheck =
    order !== null && checkPickable(order)
      ? wantsCenter && centerChecks(order).length >= 2
        ? CENTER_PICK
        : newDishCheck(order, rawPick)
      : null;
  const orderKey = order?.id ?? null;
  const pickCheck = useCallback(
    (checkId: string) => {
      if (orderKey !== null) setPickedChecks((was) => ({ ...was, [orderKey]: checkId }));
    },
    [orderKey],
  );
  // #1737: a seat chip picks the check its seat's dishes are on (a seat with none keeps the check).
  const chooseSeat = useCallback(
    (seat: number | null) => {
      setPickedSeat(seat);
      const home = order === null ? null : seatHome(order, seat);
      if (home !== null) pickCheck(home);
      // #2018: "Mesa" (no seat) is a dish for the whole table: al centro, once the bill is split
      // by dish (before that there is no check to pick, and nothing is kept for later). A seat
      // with no check of its own yet leaves "Al centro": its dish goes on the lit check.
      if (order === null || orderKey === null) return;
      if (seat === null && checkPickable(order)) pickCheck(CENTER_PICK);
      if (seat !== null && home === null) {
        setPickedChecks((was) => {
          if (was[orderKey] !== CENTER_PICK) return was;
          return Object.fromEntries(Object.entries(was).filter(([key]) => key !== orderKey));
        });
      }
    },
    [order, orderKey, pickCheck],
  );
  /** The check a dish for `seat` goes on: a seat chosen in the dish's sheet picks its own. */
  const checkFor = useCallback(
    (seat: number | null | undefined): { checkId?: string } => {
      if (order === null || activeCheck === null) return {};
      const home = seat != null && seat !== seatNow ? seatHome(order, seat) : null;
      return { checkId: home ?? activeCheck };
    },
    [order, activeCheck, seatNow],
  );
  // #1194: Cobrar with dishes unsent asks first; "Enviar y cobrar" sends them all, those "En
  // espera" too (#1714: the bill is being paid). #1626: a sold-out one never goes and comes off
  // the bill before the pay sheet (`dropSoldOut`).
  const sendAll = useCallback(() => {
    actions.send(soldOutKeys, 'all');
  }, [actions, soldOutKeys]);
  const { drop } = actions;
  const dropSoldOut = useCallback(() => drop(droppableKeys), [drop, droppableKeys]);
  // #2170: "Quitar y cobrar" takes the held dishes off, after the sold-out ones.
  const dropHeld = useCallback(
    () => drop(new Set([...droppableKeys, ...heldPay.rows.map((row) => row.key)])),
    [drop, droppableKeys, heldPay],
  );
  // #1131 and #1214: the bill opens on screen and prints; with dishes unsent, Cuenta asks first.
  const { printBill } = actions;
  const showBill = useCallback(
    (check?: { id: string; seq: number }) => {
      setBilling(check === undefined ? {} : { check });
      printBill(check);
    },
    [printBill],
  );
  const payAsk = usePayAsk({
    order,
    canSell,
    noTable: !hasTable,
    unsentCount,
    held: heldPayCount,
    dropHeld,
    soldOut: droppableCount,
    dropSoldOut,
    sending: actions.sending,
    sendNote: actions.sendNote,
    sendAll,
    paying,
    setPaying,
    showBill,
    payAfterSend,
  });
  const { disarm } = payAsk;
  // #2170 (skeptic round 2): a payment on the last check that owes while a dish is still "En
  // espera" goes back to the question first. A counter order sends everything at Cobrar (#1594).
  const askPay = payAsk.ask;
  const heldBeforeClose = useMemo(
    () =>
      hasTable && heldPay.rows.length > 0
        ? () => {
            setPaying(false);
            askPay();
          }
        : undefined,
    [hasTable, heldPay, askPay],
  );
  // #1259: the other tablet's bill of this table usually arrives while dishes are still being
  // added, before anything is sent: this tablet folds its own bill into the older one now, and
  // the screen follows the dishes. Held while a sheet, a send, a bill or a payment is open, and
  // while a dish is held back from the send.
  const joinNotice = useJoinNotice(floor);
  const { joinedAway } = joinNotice;
  const priceNotice = usePriceNotice(orderId); // TM-2129
  // #1283: the other tablet folded the bill on this screen into an older one: follow it, and say so.
  const foldedInto = order?.merged_into_order_id ?? null;
  // Not while a payment is open or money was taken on this bill: those screens have their own
  // alerts (#1128, #1142), which following the bill would hide.
  const holdsMoney = order !== null && moneyKeptOn(order) > 0;
  useEffect(() => {
    if (foldedInto === null || paying || holdsMoney) return;
    setOrderId((current) => (current === null ? current : foldedInto));
    joinedAway(null);
  }, [foldedInto, paying, holdsMoney, joinedAway]);
  // The bill that stays: a join leaves a "merged_in" mark on it. The marks it already had when
  // this screen first read it are old news; a new one is a join made while the waiter looks, and
  // they are told (a bill that was paid, cancelled or moved leaves no mark, so it says nothing).
  const thisId = order?.id ?? null;
  const marks = useRef<{ order: string; known: Set<string> } | null>(null);
  const { joinedInto: sayJoinedInto } = joinNotice;
  const deviceId = pos?.deviceId ?? null;
  useEffect(() => {
    if (thisId === null || order === null) return;
    const now = joinMarksOf(order);
    if (marks.current?.order !== thisId) {
      marks.current = { order: thisId, known: new Set(now.map((event) => event.id)) };
      return;
    }
    const fresh = now.filter((event) => !marks.current?.known.has(event.id));
    if (fresh.length === 0) return;
    for (const event of fresh) marks.current.known.add(event.id);
    // A join this tablet made itself is told by its own words (the floor's and the bill's
    // `useAutoJoin` notice, or the Unir sheet), never "otra tablet".
    if (fresh.every((event) => event.device_id === deviceId)) return;
    // The folded bill may have been of another table (a join from the move sheet), so the words
    // do not name a table.
    sayJoinedInto();
  }, [order, thisId, deviceId, sayJoinedInto]);
  // TM-2126: a tablet with no printer stays on the order after Enviar: it is told here too.
  useSentTwiceWatch(floor, deviceId, joinNotice.sentTwice);
  useAutoJoin(floor, {
    onNotice: joinNotice.joined,
    only: order?.table_id ?? null,
    paused:
      sheet !== null ||
      paying ||
      splitting ||
      voiding !== null ||
      discounting !== null ||
      reopening ||
      refundingDish ||
      refundingWhole ||
      changingMethod !== null ||
      fixingChange !== null ||
      transferring ||
      naming ||
      notingTable ||
      guestsOpen ||
      cancelling ||
      walkingOut ||
      leaving ||
      billing !== null ||
      actions.sending ||
      payAsk.asking !== null ||
      payAsk.dropping,
    onJoined: (stays) => {
      setOrderId((current) => (current === null || current === stays ? current : stays));
    },
  });
  // TM-2147: a free table another tablet ordered at while this screen was empty: take that order.
  // Called only while the screen has no order and no dish is saving (`useArrivingOrder`).
  const adoptArriving = useCallback((arrived: string) => {
    setAdoptedId(arrived);
    setOrderId((current) => current ?? arrived);
  }, []);
  const sayTakenIn = useCallback(() => {
    joinedAway(target.tableId);
  }, [joinedAway, target.tableId]);
  useArrivingOrder({
    floor,
    tableId: target.tableId,
    orderId,
    order,
    saving: actions.saving,
    deviceId,
    timeZone: voidInfo.timeZone,
    adopt: adoptArriving,
    say: joinNotice.say,
    sayJoined: sayTakenIn,
  });
  // The lines this "Enviar" sends: all but the ones "En espera"; with only those left, the button
  // is "Enviar en espera" and sends them (#1714). A plain Enviar ends any "Enviar y cobrar" still
  // waiting (#1194).
  const sendNow = useCallback(() => {
    disarm();
    actions.send(soldOutKeys, readyCount > 0 ? 'ready' : 'waiting');
  }, [readyCount, soldOutKeys, actions, disarm]);
  const items = useMemo(
    () => new Map((catalog?.sections ?? []).flatMap((s) => s.items.map((item) => [item.id, item]))),
    [catalog],
  );
  // #1930: the catalog's "Fuera de menú" item, and its id as a set for the lines that carry it.
  const offMenuItem = useMemo(() => offMenuItemOf([...items.values()]), [items]);
  const offMenuItems = useMemo(
    () => new Set([...items.values()].filter((item) => item.off_menu === true).map((i) => i.id)),
    [items],
  );
  // #1831: "Cambiar extras" on a sent dish.
  const changeExtras = useChangeExtras({
    catalog,
    items,
    pos,
    actions,
    openSheet: setSheet,
    onError: setSoldOut,
  });

  // #1204: a save that lands after "Deshacer" (or after a sheet took the notice away) must not
  // bring it back.
  const {
    added,
    set: setAdded,
    clear: clearAdded,
    undo: undoAdded,
    undoRepeat,
    later,
  } = useAddedNotice(actions.undoOne, actions.undoRows);
  const tabletScreen = useTablet();

  // #1241 "Repetir": one tap copies a sent round as unsent lines; "Deshacer" takes those off.
  const { repeat: repeatRound } = actions;
  const repeatLines = useCallback(
    (lineIds: readonly string[]) => {
      setSoldOut(null);
      // What the notice says is known only when the save lands; a "Deshacer" or a sheet opened
      // in between still wins (`later`).
      const box: { notice: AddedNotice } = { notice: { rowKey: '', text: '', kind: 'repeat' } };
      const notify = later(() => box.notice);
      // #1737: after a split by dish the copies go on the current check, like any dish added.
      repeatRound(
        lineIds,
        (result) => {
          const text = repeatNotice(result);
          if (result.added.length === 0) {
            // Nothing came back: there is nothing to undo, so the reason is said where errors are.
            setSoldOut(text);
            return;
          }
          // The copies are rows of their own (new lines are never merged), keyed by their ids.
          const first = result.added[0] ?? '';
          box.notice = { rowKey: first, rowKeys: result.added, text, kind: 'repeat' };
          notify(first);
        },
        activeCheck,
      );
    },
    [repeatRound, later, activeCheck],
  );

  const tapItem = useCallback(
    (item: MenuItem) => {
      if (catalog === null) return;
      if (!isAvailable(item)) {
        setSoldOut(S.pos.menu.soldOutToast(item.name));
        return;
      }
      setSoldOut(null);
      const rules = rulesOf(item, catalog.groups);
      const seats = seatsOf(order, guestState.target, seatNow);
      // #1903: "Cambiar" on a sent dish that ran out: the old one's void sheet opens, and once
      // the void stands this dish is added in its place (`sentReplacement`: its count, note,
      // allergy, seat, check and the options it also offers). Closing the sheet adds nothing. A
      // sent line is never rewritten: the void follows its own rules (a manager's PIN unless the
      // person may void).
      if (swappingSent !== null) {
        const old = swappingSent;
        setSwappingSent(null);
        const options = swapOptions(old, item, rules);
        if (options === null) {
          setSheet({
            item,
            rules,
            seats: { ...seats, current: old.seat ?? null },
            replacesSent: old,
            ...(item.sold_by_weight === true || item.open_price === true
              ? {}
              : { mode: 'face' as const }),
          });
        } else {
          dropPending();
          pendingSwap.current = { item, chosen: { options } };
          setVoidOut(true);
          setVoiding(old);
        }
        return;
      }
      // #1623: "Cambiar" was tapped: this dish takes the sold-out line's place.
      const swapRow =
        swapping === null ? undefined : unsentRows(rows).find((r) => r.key === swapping);
      if (swapping !== null) {
        setSwapping(null);
        if (swapRow !== undefined) {
          const options = swapOptions(swapRow.line, item, rules);
          if (options === null) {
            setSheet({
              item,
              rules,
              seats,
              swap: swapping,
              ...(item.sold_by_weight === true || item.open_price === true
                ? {}
                : { mode: 'face' as const }),
            });
          } else {
            actions.swap(swapping, item, { options });
          }
          return;
        }
      }
      // A weight or an open price has to be typed: no tap can add it.
      if (item.sold_by_weight === true || item.open_price === true) {
        setSheet({ item, rules, seats });
      } else if (rules.some((rule) => rule.min > 0)) {
        // #1174 (design 08 section 5.2): only the required groups; the last choice adds.
        setSheet({ item, rules, seats, mode: 'face' });
      } else {
        // A plain dish, or one with only optional groups (those are under "+ Extras"): adds one.
        actions.add(
          item,
          { ...(seatNow === null ? {} : { seat: seatNow }), ...checkFor(seatNow) },
          true,
          later((rowKey, saved) => {
            // #1737: after a split by dish the notice leads with the check: "Cuenta 2 · 1 × …".
            const where = rowWhere(saved, rowKey, origins);
            return {
              rowKey,
              text:
                where === null
                  ? S.pos.item.addedOne(item.name)
                  : S.pos.item.addedOneIn(item.name, where),
              kind: 'one',
            };
          }),
        );
      }
    },
    [
      catalog,
      actions,
      order,
      guestState.target,
      later,
      seatNow,
      swapping,
      swappingSent,
      rows,
      checkFor,
      origins,
    ],
  );

  // #1173 (design 08 section 5.2): the tile's "+ Extras" and "Nota" open their own short sheet. A
  // weight or an open price has to be typed, so those buttons open the whole dish sheet.
  const openQuick = useCallback(
    (item: MenuItem, mode: 'extras' | 'note') => {
      if (catalog === null) return;
      if (!isAvailable(item)) {
        setSoldOut(S.pos.menu.soldOutToast(item.name));
        return;
      }
      setSoldOut(null);
      const rules = rulesOf(item, catalog.groups);
      const typed = item.sold_by_weight === true || item.open_price === true;
      setSheet({
        item,
        rules,
        seats: seatsOf(order, guestState.target, seatNow),
        ...(typed ? {} : { mode }),
      });
    },
    [catalog, order, guestState.target, seatNow],
  );
  const openNote = useCallback(
    (item: MenuItem) => {
      openQuick(item, 'note');
    },
    [openQuick],
  );

  const edit = useCallback(
    (rowKey: string) => {
      if (catalog === null) return;
      // The sheet changes the line: "1 × ..., Deshacer" would no longer say what it does.
      setAdded(null);
      const row = unsentRows(rows).find((each) => each.key === rowKey);
      const item = row === undefined ? undefined : items.get(row.line.menu_item_id);
      // The dish left the menu after it was ordered: it can be taken off, not changed.
      if (row === undefined || item === undefined) {
        setSoldOut(S.pos.errors.item_archived);
        return;
      }
      // #1930: a dish not on the menu is changed in its own sheet (name, price, count, station).
      if (item.off_menu === true) {
        setOffMenuAsk({ typed: row.line.name, editing: { rowKey, line: row.line } });
        return;
      }
      setSheet({
        item,
        rules: rulesOf(item, catalog.groups),
        editing: { rowKey, line: row.line },
        seats: seatsOf(order, guestState.target, seatNow),
      });
    },
    [catalog, rows, items, order, guestState.target, seatNow],
  );

  // "Otro extra": the extras sheet again, on the line just added (still unsent).
  const anotherExtra = useCallback(
    (rowKey: string) => {
      setAdded(null);
      if (catalog === null) return;
      const row = unsentRows(rows).find((each) => each.key === rowKey);
      const item = row === undefined ? undefined : items.get(row.line.menu_item_id);
      if (row === undefined || item === undefined) return;
      setSheet({
        item,
        rules: rulesOf(item, catalog.groups),
        mode: 'extras',
        editing: { rowKey, line: row.line },
        seats: seatsOf(order, guestState.target, seatNow),
      });
    },
    [catalog, rows, items, order, guestState.target, seatNow],
  );

  // TM-2317 "Solo 2": the quick note just added for all the units becomes "2 sin cebolla". A line
  // that merged with another since (more units than the notice counted) is left as it is.
  const { changeNote } = actions;
  const narrowNote = useCallback(
    (rowKey: string, quick: string, count: number, units: number) => {
      setAdded(null);
      const row = unsentRows(rows).find((each) => each.key === rowKey);
      const item = row === undefined ? undefined : items.get(row.line.menu_item_id);
      if (row === undefined || item === undefined) return;
      // Checked again on the saved order, whose quantity may have moved since this screen.
      changeNote(rowKey, (note, qty) =>
        unitsOf(item.name, qty) === units ? narrowUnitNote(note, quick, count, units) : note,
      );
    },
    [rows, items, changeNote, setAdded],
  );

  // "+ Extras" on a dish just added plain (its "Deshacer" notice still up, one unit): the extra
  // goes on that line, not on a second one (#1329: dish, then its extra, billed the dish twice).
  const openExtras = useCallback(
    (item: MenuItem) => {
      if (added?.kind === 'one') {
        const row = unsentRows(rows).find((each) => each.key === added.rowKey);
        // Only the same seat's line: another chair's extra is a line of its own.
        if (
          row?.line.menu_item_id === item.id &&
          Number(row.line.qty) === 1 &&
          (row.line.seat ?? null) === seatNow
        ) {
          anotherExtra(added.rowKey);
          return;
        }
      }
      openQuick(item, 'extras');
    },
    [added, rows, anotherExtra, openQuick, seatNow],
  );

  const fallbackTitle =
    target.tableLabel != null
      ? S.pos.orderTitle.table(target.tableLabel)
      : target.channel === 'counter'
        ? S.pos.orderTitle.counter
        : target.channel === 'takeout'
          ? S.pos.orderTitle.takeout
          : S.pos.orderTitle.noTable;
  titleRef.current = fallbackTitle;
  // TM-1346: an order that already exists is read from the tablet's database. While that read is
  // on its way the header is drawn from the order as the floor showed it, with its buttons in
  // their final place and not yet pressable, so a tap never lands on a button that then moves.
  const provisional =
    order === null && orderId !== null && !loaded && target.orderId !== null
      ? peekFloorOrder(orderId)
      : null;
  const shown = order ?? provisional;
  const chipOffered =
    provisional === null
      ? nameState.offered
      : provisional.table_id == null && provisional.status === 'open';
  const chipName = provisional === null ? nameState.name : (provisional.name ?? null);
  // #1883: the table note's chip too is in its place from the first frame (not pressable until read).
  const tableNoteOffered =
    provisional === null
      ? tableNoteState.offered
      : provisional.table_id != null && provisional.status === 'open';
  const tableNoteShown =
    provisional === null
      ? tableNoteState.note
      : (provisional.note?.trim() ?? '') === ''
        ? null
        : (provisional.note ?? null);
  // #1649: the pickup chip too is in its place from the first frame (not pressable until read).
  const pickupOffered =
    provisional === null
      ? pickupState.offered
      : provisional.table_id == null &&
        provisional.channel === 'takeout' &&
        provisional.status === 'open';
  const goBack = () => {
    // Dishes nobody sent: ask once, so a forgotten comanda is one tap (design 5.3).
    // #1330: a send still in flight settles first; the question comes only if dishes remain.
    if (opening) setBackWhenRead(true);
    else if (order?.status === 'open' && canSell && leaveCount > 0) {
      // #1714: dishes "En espera" were held on purpose: they never ask.
      if (actions.sending) setLeaveAfter(true);
      else setLeaving(true);
    } else onLeave();
  };
  // Waiter loop r45 nit (#1806): the rail's "Mesas" (the place already on screen) goes back as
  // "Volver a las mesas" does; the dishes stay on the order either way.
  useOnReselect(goBack);
  // TM-2140: the system Back goes back as "Volver a las mesas" does.
  useBackAnswer(goBack, SCREEN);
  const header = (
    <OrderHeader
      order={shown}
      pending={provisional !== null}
      foldGuests={!guestState.offered}
      onGuests={
        // TM-2172: after the first send the folded count can still be changed (open table order).
        canSell &&
        provisional === null &&
        order?.status === 'open' &&
        order.table_id != null &&
        !guestState.offered
          ? () => {
              setGuestsOpen(true);
            }
          : undefined
      }
      fallbackTitle={
        nameState.name === null ? fallbackTitle : `${nameState.name} · ${fallbackTitle}`
      }
      nameChip={
        canSell && chipOffered
          ? {
              name: chipName,
              onOpen: () => {
                setNaming(true);
              },
            }
          : undefined
      }
      tableNote={
        canSell && tableNoteOffered
          ? {
              note: tableNoteShown,
              onOpen: () => {
                setNotingTable(true);
              },
            }
          : undefined
      }
      pickup={
        // #1649: in the bar, so the menu under it keeps its rows of dishes.
        canSell && pickupOffered ? (
          <PickupBar
            pickupAt={provisional === null ? pickupState.pickupAt : (provisional.pickup_at ?? null)}
            order={shown}
            timeZone={voidInfo.timeZone}
            pending={provisional !== null}
            onChoose={pickupState.choose}
            onFire={
              order === null
                ? undefined
                : () => {
                    commands?.fireKitchen(order.id).catch(() => undefined);
                  }
            }
          />
        ) : undefined
      }
      allergy={
        // #1775: once the first dish opened the order, for an open order of a person who sells;
        // in its place from the first frame of an order being read (TM-1346), not pressable yet.
        canSell && shown?.status === 'open' ? (
          <TableAllergyButton order={shown} pending={provisional !== null} />
        ) : undefined
      }
      onBack={goBack}
      headingLevel={headingLevel}
      onTransfer={
        shown?.status === 'open' &&
        pos !== null &&
        hasPermission(pos.permissions, 'pos.sell') &&
        // The floor is read again when this screen opens: the button is there before that
        // answers, as the sheet opens only once it has (TM-1346).
        // A failed read lets the tap go again (see `floorFailed` above).
        (floor !== null || hasSeenFloor())
          ? () => {
              setTransferring(true);
            }
          : undefined
      }
      onCancel={
        shown?.status === 'open' &&
        pos !== null &&
        hasPermission(pos.permissions, 'pos.sell') &&
        !(shown.payments ?? []).some((p) => p.reversal == null) &&
        activeQrCheckouts(shown, Date.now()).length === 0
          ? () => {
              setCancelling(true);
            }
          : undefined
      }
    />
  );

  // An order this screen just made (the table had none) is read back while the menu stays on
  // the screen: building it again would drop a tap made in between and the search (#895).
  const madeHere = target.orderId === null;
  const waiting = catalog === null || (orderId !== null && !loaded && !madeHere);
  if (waiting) {
    return (
      <div className="pos-order">
        {header}
        <p className="pos-status" role="status">
          {S.pos.orderScreen.loading}
        </p>
      </div>
    );
  }
  const unavailable =
    orderId !== null && loaded && order === null
      ? { title: S.pos.orderScreen.missingTitle, body: S.pos.orderScreen.missingBody }
      : order !== null && order.status !== 'open'
        ? // #1922: another tablet freed the table while this one added a dish to it.
          releasedOverALine(order) &&
          (order.lines ?? []).some(
            (l) => l.void == null && l.superseded_by == null && l.device_id === pos?.deviceId,
          )
          ? { title: S.pos.release.overTitle, body: S.pos.release.overBody }
          : { title: S.pos.orderScreen.closedTitle, body: S.pos.orderScreen.closedBody }
        : null;
  // The last payment closes the order under the pay sheet: the sheet stays (it shows the
  // receipt) and "Listo" takes the cashier back to the tables.
  // #1128: another tablet cancelled the order, or joined it to another table, while the pay
  // sheet was open (a pull usually prunes it at once, so it is gone). The sheet goes and the
  // cashier is told before taking any cash. An order this sheet closed keeps its receipt.
  if (closedHere) paidHere.current = true;
  // #1142: a cancelled order that still holds a live payment (a part payment the cancelling
  // tablet had not pulled) goes the same way, but money WAS taken: the alert says how much.
  const keptMoney = order?.status === 'cancelled' ? moneyKeptOn(order) : 0;
  // D32: a check this screen had open that another device closed. A new, empty check on the
  // same table is one tap away; what this device added stays on the closed one.
  const closedElsewhere =
    !paying && !closedHere && sawOpen.current && order !== null && order.status === 'closed';
  const anotherBill = closedElsewhere ? otherBillTarget(order, floor, target) : null;
  const elsewhereText = closedElsewhere
    ? closedElsewhereText(order, pos?.deviceId, weightItems)
    : null;
  const lostUnderSheet =
    paying && !paidHere.current && (order === null || order.status === 'cancelled');
  // TM-1844: "Pedir lo mismo" on a closed bill (this screen's early return below) picks a table.
  const sameSheet =
    orderingSame && order !== null && commands !== null && floor !== null ? (
      <OrderSameSheet
        floor={floor}
        onClose={() => {
          setOrderingSame(false);
        }}
        onPick={async (tableId) => {
          const went = await askSame(
            (from, target) => commands.orderSame(from, target),
            order.id,
            tableId,
          );
          // Nothing came back (all sold out or gone): no order was opened, say why and stay.
          if ('stay' in went) return went.stay;
          // The screen follows the dishes: the new unsent order, ready to edit and send.
          setSoldOut(went.notice);
          setOrderId(went.orderId);
          return null;
        }}
      />
    ) : null;
  if (unavailable !== null) {
    return (
      <div className="pos-order">
        {header}
        {sameSheet}
        {lostUnderSheet && (
          <div className="pos-empty" role="alert">
            <b>
              {keptMoney > 0
                ? S.pos.orderScreen.cancelledPaidTitle
                : S.pos.orderScreen.lostWhilePayingTitle}
            </b>
            <span>{lostUnderSheetBody(lastOpen.current, Date.now(), order)}</span>
            <button type="button" className="btn btn-primary btn-pos" onClick={onLeave}>
              {S.pos.orderScreen.back}
            </button>
          </div>
        )}
        {!paying && closedHere && (
          <div className="pos-empty">
            {/* #1182: "Listo" sits above the notice, which grows below it as alerts arrive. */}
            <button type="button" className="btn btn-primary btn-pos" onClick={onLeave}>
              {S.pos.pay.finish}
            </button>
            <ClosedNotice orderId={order.id} hasTable={order.table_id != null} />
          </div>
        )}
        {!paying && !closedHere && keptMoney > 0 && (
          // #1158: the same words as under the pay sheet, wherever the cashier is.
          <div className="pos-empty" role="alert">
            <b>{S.pos.orderScreen.cancelledPaidTitle}</b>
            <span>{lostUnderSheetBody(null, Date.now(), order)}</span>
            {cancelUnprinted !== null && <span role="alert">{cancelUnprinted}</span>}
            <button type="button" className="btn btn-primary btn-pos" onClick={onLeave}>
              {S.pos.orderScreen.back}
            </button>
          </div>
        )}
        {closedElsewhere && (
          // D32: another device closed the check this one had open.
          <div className="pos-empty" role="alert" data-testid="closed-elsewhere">
            <b>{S.pos.orderScreen.closedElsewhereTitle}</b>
            {/* #1988: what the closing tablet never saw is still owed: how much, and which */}
            {elsewhereText?.due != null && (
              <span className="pos-receipt-note is-bad" data-testid="closed-elsewhere-due">
                {elsewhereText.due}
              </span>
            )}
            <span>{elsewhereText?.note}</span>
            {anotherBill !== null && onOpenAnother !== undefined && (
              <button
                type="button"
                className="btn btn-primary btn-pos"
                onClick={() => {
                  onOpenAnother(anotherBill);
                }}
              >
                {S.pos.orderScreen.openAnother(anotherBill.tableLabel ?? '')}
              </button>
            )}
            <button type="button" className="btn btn-outline btn-pos" onClick={onLeave}>
              {S.pos.orderScreen.back}
            </button>
          </div>
        )}
        {!paying &&
          !closedHere &&
          keptMoney === 0 &&
          !closedElsewhere &&
          order?.status === 'closed' && (
            <>
              {cancelUnprinted !== null && <span role="alert">{cancelUnprinted}</span>}
              <ClosedBill
                order={order}
                names={voidInfo.names}
                discountReasons={discountLabels}
                weightItems={weightItems}
                offMenuItems={catalog.offMenuItems}
                // #2095: the remake sheet of a closed bill is drawn there (this branch returns
                // before the open order's sheets)
                remake={canRemake ? actions.remakeSent : null}
                quickNotes={quickNotesOf(voidInfo.quickNotes, S.pos.item.quickNotes)}
                stations={stations}
                {...(heldNow
                  ? {}
                  : {
                      onRefund: () => {
                        setRefundingDish(true);
                      },
                      // #1851: "Devolver toda la cuenta"
                      onRefundWhole: () => {
                        setRefundingWhole(true);
                      },
                      onFixChange: setFixingChange,
                      onChangeMethod: setChangingMethod,
                    })}
                onReopen={() => {
                  setReopening(true);
                }}
                onSame={() => {
                  setOrderingSame(true);
                }}
              />
            </>
          )}
        {!paying && !closedHere && keptMoney === 0 && order?.status !== 'closed' && (
          <div className="pos-empty" role="status">
            <b>{unavailable.title}</b>
            <span>{unavailable.body}</span>
            {cancelUnprinted !== null && (
              <>
                <span role="alert">{cancelUnprinted}</span>
                <button type="button" className="btn btn-primary btn-pos" onClick={onLeave}>
                  {S.pos.cancelSheet.done}
                </button>
              </>
            )}
          </div>
        )}
        {refundingDish && order !== null && pos !== null && (
          <RefundSheet
            order={order}
            authority={pos.authority}
            onClose={() => {
              setRefundingDish(false);
            }}
            onConfirm={async (input) => {
              if (commands === null) throw new PosError('not_found', 'the tablet has no orders');
              await commands.refundDish(order.id, input);
            }}
          />
        )}
        {changingMethod !== null && order !== null && pos !== null && (
          <ChangeMethodSheet
            order={order}
            payment={changingMethod}
            authority={pos.authority}
            names={voidInfo.names}
            onClose={() => {
              setChangingMethod(null);
            }}
            onConfirm={async (input) => {
              if (commands === null) throw new PosError('not_found', 'the tablet has no orders');
              await commands.changePaymentMethod(order.id, changingMethod.id, input);
            }}
          />
        )}
        {refundingWhole && order !== null && pos !== null && (
          <WholeRefundSheet
            order={order}
            authority={pos.authority}
            onClose={() => {
              setRefundingWhole(false);
            }}
            onConfirm={async (input) => {
              if (commands === null) throw new PosError('not_found', 'the tablet has no orders');
              await commands.refundWholeBill(order.id, input);
            }}
          />
        )}
        {fixingChange !== null && order !== null && pos !== null && (
          <FixChangeSheet
            folio={order.folio}
            payment={fixingChange}
            given={standingFixOf(order, fixingChange.id)?.data.change_given ?? null}
            authority={pos.authority}
            mayAlone={
              fixingChange.created_by === pos.staffId &&
              hasPermission(pos.permissions, 'pos.cash_movement')
            }
            onClose={() => {
              setFixingChange(null);
            }}
            onConfirm={async (input) => {
              if (commands === null) throw new PosError('not_found', 'the tablet has no orders');
              await commands.fixChange(order.id, { ...input, paymentId: fixingChange.id });
            }}
          />
        )}
        {reopening && order !== null && pos !== null && (
          <ReopenSheet
            folio={order.folio}
            authority={pos.authority}
            onClose={() => {
              payAfterReopen.current = false;
              setReopening(false);
            }}
            onConfirm={async (input) => {
              if (commands === null) throw new PosError('not_found', 'the tablet has no orders');
              await commands.reopenOrder(order.id, input);
              setReopening(false);
            }}
          />
        )}
        {paying && !lostUnderSheet && order !== null && (
          <PaySheet
            key="pay"
            order={order}
            origins={origins}
            sendNote={payAsk.paySend ? actions.sendNote : null}
            onHeldBeforeClose={heldBeforeClose}
            onClose={() => {
              // The sheet showed the notice already: the screen must not print it again.
              sawOpen.current = false;
              setPaying(false);
              onLeave();
            }}
          />
        )}
      </div>
    );
  }

  // The payments (#803): over the menu, or, on a phone with a split's parts also over the menu,
  // at the top of the lines in the order sheet (#1320: two strips were 120 px of a 844 px screen
  // and the menu kept one row). The parts say which are paid, the bar what is left.
  const paymentsInSheet =
    !tabletScreen &&
    order !== null &&
    order.status === 'open' &&
    rows.length > 0 &&
    isSplit(order) &&
    (order.payments ?? []).length > 0;
  const paymentsStrip = order !== null && (
    <PaymentsStrip
      order={order}
      names={voidInfo.names}
      refundStates={refunds.states}
      onRefund={
        pos !== null && hasPermission(pos.permissions, 'pos.pay')
          ? (payment) => {
              setRefunding(payment);
            }
          : undefined
      }
      onReverse={
        pos !== null && hasPermission(pos.permissions, 'pos.pay')
          ? (payment) => {
              setReversing(payment);
            }
          : undefined
      }
    />
  );
  // TM-2111: "Pedir PIN para ampliar" opens the sheet on the bill's own percent and reason.
  const billOff = order?.discount;
  const widening =
    discounting?.widen === true && billOff?.kind === 'percent' && billOff.percent != null
      ? {
          percent: String(Number(billOff.percent)),
          reasonCode: billOff.reason_code,
          // TM-2277: given again for the same group of dishes
          scope: billOff.scope ?? null,
        }
      : null;
  return (
    <div className="pos-order">
      {header}
      <OrderSyncNote />
      <JoinNotice text={joinNotice.text} />
      <PriceNotice text={priceNotice} />
      {order !== null && (
        <OrderTwoBills
          order={order}
          floor={floor}
          onSheet={(sourceId) => {
            // The sheet joins the bill on screen into another: start from the one that can go.
            if (sourceId !== order.id) setOrderId(sourceId);
            setFromBand(true);
            setTransferring(true);
          }}
          onJoined={setOrderId}
        />
      )}
      {(guestState.error ?? nameState.error ?? pickupState.error ?? tableNoteState.error) !==
        null && (
        <p role="alert" className="pos-detail-empty">
          {guestState.error ?? nameState.error ?? pickupState.error ?? tableNoteState.error}
        </p>
      )}
      {guestsOpen && (
        <GuestsSheet
          guests={guestState.guests}
          onChoose={guestState.choose}
          onClose={() => {
            setGuestsOpen(false);
          }}
        />
      )}
      {notingTable && (
        <TableNoteSheet
          note={tableNoteState.note}
          sent={(order?.lines ?? []).some((line) => line.sent_at != null)}
          onSave={tableNoteState.choose}
          onClose={() => {
            setNotingTable(false);
          }}
        />
      )}
      {naming && (
        <NameSheet
          name={nameState.name}
          // #1888: the delivery apps' chips, on an order with no table
          apps={appsFor(
            order?.channel ?? (target.tableId !== null ? 'dine_in' : (target.channel ?? 'takeout')),
          )}
          onSave={nameState.choose}
          onClose={() => {
            setNaming(false);
          }}
        />
      )}
      {/* The strips share rows on a tablet, so a reopened check keeps the ticket in view (#960). */}
      <div className="pos-order-strips">
        {order !== null && (order.reopen_count ?? 0) > 0 && (
          <ReopenBand closable={closable} trail={reopenTrail}>
            {closable && (
              <button
                type="button"
                className="btn btn-primary btn-pos"
                onClick={() => {
                  if (commands === null) return;
                  setCloseFailed(null);
                  commands.closeAgain(order.id).catch((failure: unknown) => {
                    setCloseFailed(messageOf(failure));
                  });
                }}
              >
                {S.pos.reopen.closeAgain}
              </button>
            )}
            {closeFailed !== null && <span role="alert">{closeFailed}</span>}
          </ReopenBand>
        )}
        {/* TM-2322: a reopened bill paid in full has no Cuenta button; the factura goes here,
            outside the band (its form is a sheet, and the band is a live region). */}
        {order !== null && (order.reopen_count ?? 0) > 0 && closable && (
          <div className="pos-reopen-factura">
            <ClosedFactura order={order} />
          </div>
        )}
        {order !== null && <QrNotes order={order} now={toTabletClock(now)} />}
        {swapName !== null && (
          <div className="pos-swap-pick" role="status" data-testid="swap-pick">
            <span>{S.pos.ticket.swapPick(swapName)}</span>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => {
                setSwapping(null);
                setSwappingSent(null);
              }}
            >
              {S.pos.ticket.swapCancel}
            </button>
          </div>
        )}
        {!paymentsInSheet && paymentsStrip}
        {(order === null || order.status === 'open') && rows.length === 0 && <ChecksStripSpace />}
        {order !== null && order.status === 'open' && rows.length > 0 && (
          <ChecksStrip
            order={order}
            origins={origins}
            current={activeCheck}
            {...(canSell ? { onPick: pickCheck } : {})}
            busy={actions.sending}
            onPrint={(id, seq) => {
              payAsk.askBill({ id, seq });
            }}
            onSplit={() => {
              setSplitting(true);
            }}
          />
        )}
      </div>
      <div className="pos-order-body">
        <MenuPane
          catalog={catalog}
          entryOrderId={target.orderId}
          orderId={orderId}
          unsent={unsent}
          onTap={tapItem}
          onExtras={openExtras}
          onNote={openNote}
          openAt={menuAt}
          onOffMenu={(typed) => {
            setSoldOut(null);
            setOffMenuAsk({ typed });
          }}
        />
        <Ticket
          order={order}
          stations={stations}
          readyLines={readyLines}
          rows={rows}
          origins={origins}
          guestChips={
            // Steps aside while a send problem is on the ticket: that is what needs the room.
            guestState.offered &&
            canSell &&
            (actions.sendNote === null || actions.sendNote.tone === 'ok') ? (
              <GuestChips guests={guestState.guests} onChoose={guestState.choose} />
            ) : undefined
          }
          seatStrip={
            seatStrip ? (
              <SeatStrip {...seatsOf(order, guestState.target, seatNow)} onChoose={chooseSeat} />
            ) : undefined
          }
          paymentsInSheet={paymentsInSheet && paymentsStrip !== false ? paymentsStrip : undefined}
          error={actions.error ?? soldOut ?? zeroFailed}
          onDismissError={() => {
            actions.clearError();
            setSoldOut(null);
            setZeroFailed(null);
          }}
          onStep={actions.step}
          onEdit={edit}
          onRemove={actions.remove}
          onPay={pos !== null && hasPermission(pos.permissions, 'pos.pay') ? payAsk.ask : undefined}
          onCloseAtZero={
            // #1854: never while a guest pays by QR (their hold could still capture)
            pos !== null &&
            hasPermission(pos.permissions, 'pos.pay') &&
            (order === null || activeQrCheckouts(order, toTabletClock(now)).length === 0)
              ? closeAtZeroNow
              : undefined
          }
          sending={actions.sending}
          printingAt={actions.printingAt}
          sendTo={sendTo}
          // The bill sheet says it itself while it is open.
          sendNote={billing === null ? actions.sendNote : null}
          pending={pending}
          offer={
            <RerouteOffer
              failures={actions.failures}
              config={printing}
              busy={actions.sending}
              onReroute={actions.reroute}
            />
          }
          onSend={sendNow}
          owed={owedCount}
          held={held}
          onToggleHold={toggleHold}
          soldOut={soldOutKeys}
          onSwap={
            canSell
              ? (rowKey: string) => {
                  setSwappingSent(null);
                  setSwapping(rowKey);
                }
              : undefined
          }
          soldOutSent={soldOutSent}
          onSwapSent={canSell && order?.status === 'open' ? swapSent : undefined}
          onDropSent={order?.status === 'open' ? dropSent : undefined}
          timeZone={voidInfo.timeZone}
          // TODO: #1038 rush lines.
          reprints={reprints}
          onReprint={actions.reprintKitchen}
          roundReprints={roundReprints}
          voidReprints={voidReprints}
          onReprintVoid={actions.reprintVoid}
          onBill={() => {
            payAsk.askBill();
          }}
          onSplit={() => {
            setSplitting(true);
          }}
          {...(order === null ? {} : { splitWords: splitWords(order) })}
          onWalkOut={
            canSell && order !== null && walkoutOffered(order, now)
              ? () => {
                  setWalkingOut(true);
                }
              : undefined
          }
          onVoid={(line: OrderLine) => {
            dropPending();
            setVoidOut(false);
            setVoiding(line);
          }}
          {...(canRemake ? { onRemake: setRemaking } : {})}
          {...(canSell && order?.status === 'open'
            ? {
                quickSwap: {
                  can: (line: OrderLine) =>
                    canQuickVoid(order, line, pos.staffId, Date.now()) &&
                    !voidWouldOverpay(order, line.id),
                  onSwap: (line: OrderLine) => {
                    actions
                      .voidSent(line, {
                        reasonCode: 'wrong_item',
                        note: null,
                        wasPrepared: false,
                        quick: true,
                        authorizer: null,
                      })
                      .then(
                        () => {
                          setMenuAt((last) => ({
                            itemId: line.menu_item_id,
                            nonce: (last?.nonce ?? 0) + 1,
                          }));
                        },
                        () => {
                          // The window closed on the way: the usual void sheet takes over.
                          // TODO: #2094 say "Ya no se puede anular sin PIN..." here too.
                          setQuickClosed(line.id);
                          setVoiding(line);
                        },
                      );
                  },
                },
              }
            : {})}
          {...(canRemake && order?.status === 'open'
            ? { onChangeExtras: changeExtras.open, canChangeExtras: changeExtras.canChange }
            : {})}
          {...(canSell && order?.status === 'open' ? { onMove: actions.moveLine } : {})}
          {...(canSell && order?.status === 'open' ? { onRepeat: repeatLines } : {})}
          voided={voided}
          weightItems={weightItems}
          offMenuItems={offMenuItems}
          names={voidInfo.names}
          reasons={reasonLabels}
          discountReasons={discountLabels}
          onDiscount={(line) => {
            setDiscounting({ line });
          }}
          {...(canSell && order?.status === 'open'
            ? {
                onWidenDiscount: () => {
                  setDiscounting({ line: null, widen: true });
                },
              }
            : {})}
          onRemoveDiscount={(line) => {
            void actions.removeDiscount(line);
          }}
        />
      </div>
      <p className="pos-sr" role="status">
        {actions.said}
      </p>
      {paying && order !== null && (
        <PaySheet
          key="pay"
          order={order}
          origins={origins}
          sendNote={payAsk.paySend ? actions.sendNote : null}
          onHeldBeforeClose={heldBeforeClose}
          onClose={() => {
            setPaying(false);
          }}
          onLeaveClosed={() => {
            // The undo reopened the bill before this sheet heard of it (TM-1455).
            sawOpen.current = false;
            setPaying(false);
            onLeave();
          }}
        />
      )}
      {payAsk.asking !== null && (
        <PayUnsentSheet
          kind={payAsk.asking.kind}
          unsent={unsentCount}
          held={heldPayCount}
          heldAmount={heldPayAmount}
          canDropHeld={heldPay.droppable}
          soldOut={droppableCount}
          onClose={payAsk.dismiss}
          onPay={payAsk.goAnyway}
          onSendAndPay={payAsk.sendAndGo}
        />
      )}
      {leaving && (
        <LeaveSheet
          unsent={leaveCount}
          soldOut={leaveSoldOut}
          onClose={() => {
            setLeaving(false);
          }}
          onLeave={onLeave}
          onSend={() => {
            setLeaving(false);
            // #1718: "Enviar" here sends her own dishes; another waiter's draft stays unsent.
            // #1714: the question comes only with dishes to go, so "En espera" ones stay.
            if (othersKeys.size === 0) sendNow();
            else {
              disarm();
              actions.send(soldOutKeys, 'ready', othersKeys);
            }
          }}
        />
      )}
      {billing !== null && order !== null && (
        <BillSheet
          order={order}
          checkId={billing.check?.id}
          weightItems={weightItems}
          offMenuItems={catalog.offMenuItems}
          note={actions.sendNote}
          busy={actions.sending}
          onPrintAgain={() => {
            actions.printBill(billing.check);
          }}
          onClose={() => {
            setBilling(null);
          }}
        />
      )}
      {actions.unsure[0] !== undefined && (
        <UnsureSheet
          station={actions.unsure[0].stationName}
          printer={actions.unsure[0].printer?.name}
          busy={actions.sending}
          onYes={actions.confirmUnsure}
          onAgain={actions.reprintUnsure}
          onClose={actions.dismissUnsure}
        />
      )}
      {splitting && order !== null && commands !== null && (
        <SplitSheet
          order={order}
          weightItems={weightItems}
          seatsEnabled={voidInfo.seatsEnabled}
          onClose={() => {
            setSplitting(false);
          }}
          onEqual={async (parts) => {
            await commands.splitEqual(order.id, parts);
          }}
          onByItem={async (count, placement, shares) => {
            await commands.splitByItem(order.id, count, placement, shares);
          }}
          onBySeat={async () => {
            await commands.splitBySeat(order.id);
          }}
          origins={origins}
          onByOrigin={async (split) => {
            // #1625: what came after the join is shared by every table's check.
            await commands.splitByItem(order.id, split.count, split.placement, split.shares);
          }}
          onSingle={async () => {
            await commands.unsplit(order.id);
          }}
        />
      )}
      {reversing !== null && order !== null && pos !== null && (
        <ReversePaymentSheet
          folio={order.folio}
          what={paymentLabel(reversing)}
          authority={pos.authority}
          tipPaidOut={tipPaidOut}
          onClose={() => {
            setReversing(null);
          }}
          onConfirm={async (input) => {
            if (commands === null) throw new PosError('not_found', 'the tablet has no orders');
            await commands.reversePayment(order.id, reversing.id, input);
            setReversing(null);
          }}
        />
      )}
      {refunding !== null && order !== null && pos !== null && (
        <RefundQrSheet
          folio={order.folio}
          paymentId={refunding.id}
          what={paymentLabel(refunding)}
          authority={pos.authority}
          onClose={() => {
            setRefunding(null);
          }}
          onAsked={() => {
            refunds.asked(refunding.id);
            setRefunding(null);
          }}
        />
      )}
      {transferring && order !== null && pos !== null && commands !== null && floor !== null && (
        <TransferSheet
          order={order}
          floor={floor}
          authority={pos.authority}
          canVoid={hasPermission(pos.permissions, 'pos.void')}
          canDiscount={hasPermission(pos.permissions, 'pos.discount')}
          {...(fromBand ? { initialMode: 'merge' as const } : {})}
          onClose={() => {
            setFromBand(false);
            setTransferring(false);
          }}
          onMove={async (tableId) => {
            await commands.moveTable(order.id, tableId);
          }}
          onWaiter={async (staffId) => {
            await commands.changeWaiter(order.id, staffId);
          }}
          onMerge={async (source, target, authorizer) => {
            await commands.mergeOrders(source.id, target.id, authorizer);
            // The screen follows the dishes: the bill that stays has them now (this one, when it
            // had a payment and the other joined into it, #1996).
            setOrderId(target.id);
            // TM-2197: a join has no Deshacer, and the toast says so.
            setJoined({ from: orderTitle(source), to: orderTitle(target) });
          }}
        />
      )}
      {discounting !== null && order !== null && pos !== null && (
        <DiscountSheet
          dish={discounting.line?.name ?? null}
          base={discounting.line === null ? orderBase(order) : discounting.line.amounts.gross}
          // TM-2277: "Solo comida" / "Solo bebidas" come off their own dishes
          baseOf={(scope) => (scope === null ? orderBase(order) : orderDiscountBase(order, scope))}
          // TM-2277: the order's other dishes, to tick for the same discount with one PIN
          others={
            discounting.line === null
              ? []
              : (order.lines ?? [])
                  .filter(
                    (l) =>
                      counts(l) && l.id !== discounting.line?.id && l.discount?.kind !== 'courtesy',
                  )
                  .map((l) => ({ id: l.id, name: l.name, line: l }))
          }
          qty={discounting.line?.qty ?? null}
          units={discounting.line === null ? null : wholeUnits(discounting.line, weightItems)}
          totalWith={(value) =>
            discounting.line === null ? null : totalWith(order, discounting.line.id, value)
          }
          canGive={hasPermission(pos.permissions, 'pos.discount')}
          initial={widening}
          authority={pos.authority}
          reasons={voidInfo.discountReasons}
          onClose={() => {
            setDiscounting(null);
          }}
          onConfirm={async (input, also) => {
            // TM-2111: asked again with the same percent, reason and note, at what it is worth now
            const note = widening === null ? {} : { note: order.discount?.note ?? null };
            await (discounting.line === null
              ? actions.discountOrder({ ...input, ...note })
              : also.length > 0
                ? actions.discountLines(
                    [discounting.line, ...(order.lines ?? []).filter((l) => also.includes(l.id))],
                    input,
                  )
                : actions.discountLine(discounting.line, input));
            setDiscounting(null);
          }}
        />
      )}
      {walkingOut && order !== null && pos !== null && commands !== null && (
        <WalkoutSheet
          where={
            order.table_label != null ? S.pos.orderTitle.table(order.table_label) : order.folio
          }
          due={order.totals.due}
          paid={order.totals.paid}
          unsent={hasUnsentDish(order)}
          authority={pos.authority}
          onClose={() => {
            setWalkingOut(false);
          }}
          onConfirm={async (input) => {
            const closed = await commands.walkOut(order.id, input);
            setWalkingOut(false);
            const where =
              closed.table_label != null
                ? S.pos.orderTitle.table(closed.table_label)
                : closed.folio;
            onWalkedOut?.({
              orderId: closed.id,
              text: S.pos.walkoutSheet.toast(where, formatCentavos(closed.totals.due)),
            });
          }}
        />
      )}
      {cancelling && order !== null && pos !== null && commands !== null && (
        <CancelOrderSheet
          folio={order.folio}
          free={cameToNothing(order)}
          dishesSent={(order.lines ?? []).some(
            (l) => l.sent_at != null && l.void == null && l.superseded_by == null,
          )}
          hadPayment={(order.payments ?? []).length > 0}
          authority={pos.authority}
          reasons={voidInfo.reasons}
          onClose={() => {
            setCancelling(false);
          }}
          onConfirm={async (input) => {
            const cancelled = await commands.cancelOrder(order.id, input);
            setCancelling(false);
            // Only the dishes this cancel voided: an earlier void's ticket is its own business.
            const names = failedVoidStations(cancelled, cancelVoidedLineIds(cancelled))
              .map((stationId) => stations.find((s) => s.id === stationId)?.name)
              .filter((name): name is string => name !== undefined);
            if (names.length > 0) {
              // The check is cancelled; say which station got no ticket before leaving.
              setCancelUnprinted(S.pos.cancelSheet.printFailed(names.join(', ')));
              return;
            }
            // The check is gone from the floor: back to the tables.
            onLeave();
          }}
        />
      )}
      {voiding !== null && pos !== null && (
        <VoidSheet
          line={voiding}
          authority={pos.authority}
          canVoid={hasPermission(pos.permissions, 'pos.void')}
          paid={order !== null && voidWouldOverpay(order, voiding.id)}
          reasons={voidInfo.reasons}
          weightItems={weightItems}
          quickUntil={
            // #2049: only for a person with no `pos.void`; one who holds it already voids with no
            // PIN and still answers "¿Ya se preparó?" (the waste count is theirs to keep).
            order !== null &&
            quickClosed !== voiding.id &&
            !hasPermission(pos.permissions, 'pos.void') &&
            canQuickVoid(order, voiding, pos.staffId, Date.now()) &&
            voiding.sent_at != null
              ? Date.parse(voiding.sent_at) + QUICK_VOID_UI_MS
              : null
          }
          preset={voidOut ? SOLD_OUT_VOID : undefined}
          onClose={() => {
            // #1903: no void, no new dish: the old one stays on the bill with its red band, so
            // the table is never charged for both.
            dropPending();
            setVoiding(null);
            setVoidOut(false);
          }}
          onConfirm={async (input) => {
            // A refused void rejects here: the sheet says why and stays, the new dish waits.
            await actions.voidSent(voiding, input);
            const swap = pendingSwap.current;
            pendingSwap.current = null;
            if (swap !== null) {
              // #1903: the new dish goes where the old one was (its seat, its check).
              actions.add(
                swap.item,
                sentReplacement(voiding, swap.item, swap.chosen, input.qty),
                false,
              );
            }
            setVoiding(null);
            setVoidOut(false);
          }}
        />
      )}
      {changeExtras.pinSheet}
      {remaking !== null && (
        <RemakeSheet
          line={remaking}
          quickNotes={quickNotesOf(voidInfo.quickNotes, S.pos.item.quickNotes)}
          stations={stations}
          {...(order?.status === 'open' && changeExtras.canChange(remaking)
            ? {
                onChangeExtras: () => {
                  const line = remaking;
                  setRemaking(null);
                  changeExtras.open(line);
                },
              }
            : {})}
          onClose={() => {
            setRemaking(null);
          }}
          onConfirm={async (input) => {
            await actions.remakeSent(remaking, input);
            setRemaking(null);
          }}
        />
      )}
      {offMenuAsk !== null && offMenuItem !== undefined && (
        <OffMenuSheet
          // A new sheet for each dish and for each line changed.
          key={offMenuAsk.editing?.rowKey ?? offMenuAsk.typed}
          item={offMenuItem}
          typed={offMenuAsk.typed}
          stations={stations}
          limit={voidInfo.offMenuPinAbove}
          authority={pos?.authority ?? null}
          {...(offMenuAsk.editing === undefined
            ? {}
            : {
                initial: {
                  name: offMenuAsk.editing.line.name,
                  priceText: pesosText(offMenuAsk.editing.line.price),
                  qty: wholeQty(offMenuAsk.editing.line.qty) ?? 1,
                  stationId: offMenuAsk.editing.line.station_id ?? null,
                },
              })}
          onClose={() => {
            setOffMenuAsk(null);
          }}
          onSubmit={(choice: OffMenuChoice, approval) => {
            const { editing } = offMenuAsk;
            const input = {
              name: choice.name,
              unitPrice: choice.unitPrice,
              qty: choice.qty,
              stationId: choice.stationId,
              ...(approval === undefined ? {} : { priceApproval: approval }),
            };
            if (editing === undefined) {
              actions.add(
                offMenuItem,
                { ...input, ...(seatNow === null ? {} : { seat: seatNow }), ...checkFor(seatNow) },
                false,
              );
            } else {
              actions.replace(editing.rowKey, {
                ...input,
                options: [],
                note: editing.line.note ?? null,
                allergy: editing.line.allergy ?? null,
                seat: editing.line.seat ?? null,
              });
            }
            setOffMenuAsk(null);
          }}
        />
      )}
      <ItemSheet
        target={
          // #1775: what was typed as "Otra" on this table, and the table's allergy.
          sheet === null
            ? null
            : {
                ...sheet,
                allergyHints: {
                  typed: typedAllergies(
                    order,
                    quickNotesOf(voidInfo.quickNotes, S.pos.item.quickNotes),
                  ),
                  atTable: tableAllergyText(order),
                },
              }
        }
        quickNotes={quickNotesOf(voidInfo.quickNotes, S.pos.item.quickNotes)}
        authority={pos?.authority ?? null}
        canDiscount={pos !== null && hasPermission(pos.permissions, 'pos.discount')}
        discountReasons={discountLabels}
        tableNote={
          tableNoteState.offered ? { note: tableNoteState.note, save: tableNoteState.commit } : null
        }
        onClose={() => {
          setSheet(null);
        }}
        onRemove={(rowKey) => {
          actions.remove(rowKey);
          setSheet(null);
        }}
        onSubmit={(choice, chosen) => {
          if (chosen.sentChange === true) {
            changeExtras.submit(choice, chosen);
            return;
          }
          // An extra just added says so, with the way to add another to the same line.
          const withExtra = chosen.mode === 'extras';
          const extraNames = chosen.rules
            .filter((rule) => rule.min === 0)
            .flatMap((rule) =>
              rule.options
                .filter((option) => choice.options.some((o) => o.optionId === option.id))
                .map((option) => option.name),
            );
          // No extra left on the line (all taken off): nothing to say or to add to.
          const text =
            withExtra && extraNames.length > 0
              ? S.pos.item.addedWith(chosen.item.name, extraNames)
              : null;
          // TM-2317: a quick note added for all the units of a line says so, and offers "Solo 2".
          const noteUnits = unitsOf(chosen.item.name, choice.qty ?? 1);
          const wholeQuickOf =
            withExtra || noteUnits < 2
              ? undefined
              : wholeQuick(choice.note, quickNotesOf(voidInfo.quickNotes, S.pos.item.quickNotes));
          // No notice when "Solo N" would not fit the 80 characters of the note (TM-2271).
          const wholeQuickNote =
            wholeQuickOf !== undefined && canNarrow(choice.note ?? '', wholeQuickOf, noteUnits)
              ? wholeQuickOf
              : undefined;
          if (chosen.swap !== undefined) {
            actions.swap(chosen.swap, chosen.item, choice);
          } else if (chosen.replacesSent !== undefined) {
            // #1903: the old dish's void sheet first; the new one is added once the void stands.
            dropPending();
            pendingSwap.current = { item: chosen.item, chosen: choice };
            setVoidOut(true);
            setVoiding(chosen.replacesSent);
          } else if (chosen.editing === undefined) {
            // #1737: after a split by dish the notice leads with the check: "Cuenta 2 · …".
            actions.add(
              chosen.item,
              { ...choice, ...checkFor(choice.seat) },
              sheetAddMerges(chosen.item, chosen.mode),
              withExtra && text !== null
                ? later((rowKey, saved) => {
                    const where = rowWhere(saved, rowKey, origins);
                    return {
                      rowKey,
                      text:
                        where === null
                          ? text
                          : S.pos.item.addedWithIn(chosen.item.name, extraNames, where),
                      kind: 'extra',
                    };
                  })
                : wholeQuickNote !== undefined
                  ? later((rowKey) => ({
                      rowKey,
                      text: S.pos.item.noteForAll(wholeQuickNote, noteUnits),
                      kind: 'units',
                      whole: { quick: wholeQuickNote, units: noteUnits },
                    }))
                  : chosen.mode === 'face'
                    ? later((rowKey, saved) => {
                        const where = rowWhere(saved, rowKey, origins);
                        return {
                          rowKey,
                          text:
                            where === null
                              ? S.pos.item.addedOne(chosen.item.name)
                              : S.pos.item.addedOneIn(chosen.item.name, where),
                          kind: 'one',
                        };
                      })
                    : undefined,
            );
          } else {
            actions.replace(chosen.editing.rowKey, choice);
            setAdded(
              withExtra && text !== null
                ? { rowKey: chosen.editing.rowKey, text, kind: 'extra' }
                : null,
            );
          }
          setSheet(null);
        }}
      />
      <JoinedToast notice={joined} onGone={clearJoined} />
      <AddedToast
        // Gone with its line: once it is sent (or taken off), "Otro extra" has nothing to change.
        notice={
          added !== null &&
          unsentRows(rows).some((row) =>
            added.kind === 'repeat'
              ? added.rowKeys?.includes(row.key) === true
              : row.key === added.rowKey,
          )
            ? added
            : null
        }
        onAnother={anotherExtra}
        onNarrow={narrowNote}
        onUndo={undoAdded}
        onUndoRepeat={undoRepeat}
        onGone={clearAdded}
      />
    </div>
  );
}
