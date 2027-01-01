import {
  type Centavos,
  type Check,
  hasPermission,
  type Order,
  type Payment,
} from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import { usePosContext } from '../PosContext';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { localDb, localSync } from '../../../local/store';
import { useStations } from '../../../local/useStations';
import { useKitchenStaff } from '../../../local/useKitchen';
import { kitchenMissingOf } from '../floor/kitchenWait';
import { type CardTerminal, readCardTerminals, readTipPresets } from '../../../local/queries';
import { type OrderCommands, useOrderCommands } from '../../../local/orderStore';
import { payableChecks } from '../../../local/leftoverChecks';
import { isBigTipOn } from '../../../local/paymentDocs';
import { activeQrCheckout, activeQrCheckouts } from '../../../local/qrPay';
import type { PinKeys } from '../../../pin/pinCrypto';
import { BigTipSheet } from './BigTipSheet';
import { formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { messageOf, printFailureText, type SendNote } from '../useOrderActions';
import { Icon } from '../../../ui/Icon';
import { orderTitle, pickupTitle } from '../orders';
import { UndoOnSheet } from '../UndoChargeToast';
import { clearUndo, offerUndo } from '../undoOffer';
import { closeSteps, type ReceiptState, type Says } from './closeSteps';
import { appOfOrder, appReference, firstForm, followName, pickApp } from './appPay';
import {
  type CheckDue,
  type Draft,
  type Form,
  guestShares,
  isGuestShare,
  partPaid,
  presetTip,
  readDraft,
  switchMethod,
  takesNoTip,
  totalDue,
} from './draft';
import { terminalsInUse } from './terminals';
import {
  divideChips,
  type Filled,
  firstShare,
  followTarget,
  livePaid,
  nextFilled,
  rememberedSplit,
  suggestedParts,
} from './divide';
import { parsePesos, pesosText } from './pesos';
import { quickCash } from './quickCash';
import type { Origins } from '../../../local/lineOrigins';
import { CheckChips } from './CheckChips';
import { useDollarRateOn } from '../cash/DollarRateRow';
import { DOLLARS, formatUsd } from '../../../stringsDollars';
import { DollarPay } from './DollarPay';
import { type DollarDraft, pickDollars, readDollarDraft, withoutDollars } from './dollars';
import { doneButtonClasses } from './doneButtons';
import { TipAmountField } from './TipAmountField';
import { DrawerAskChip, drawerAsk, OpenDrawerInline } from './OpenDrawerInline';
import { EarlyCashRow } from '../cash/EarlyCash';
import { useDrawerState } from '../../../local/drawerState';
import { useShiftCommands } from '../../../local/shiftStore';
import '../bill.css';
import '../orderSheet.css';
import '../pay.css';

const T = S.pos.pay;
/** How long "Cuenta cerrada" shows after a one-tap exact payment before Mesas is back. */
const AUTO_LEAVE_MS = 1200;

interface PaySheetProps {
  order: Order;
  /**
   * #1594: what the send that came before Cobrar said (an order with no table sends its dishes
   * first). A ticket that did not print is told here, in the one-line form, and never blocks.
   */
  sendNote?: SendNote | null;
  onClose: () => void;
  /**
   * TM-1455: where "Deshacer cobro" goes after it took back the payment that closed the bill: to
   * Mesas. Whether the order on screen already shows the bill open again or still closed, it is
   * the same screen; `onClose` alone would stay on a table that just reopened.
   */
  onLeaveClosed?: () => void;
  /** #1621: after a join, a check of one table's dishes reads "Mesa 2". */
  origins?: Origins | null;
  /**
   * #2170: given while the check being paid is the last that owes and a dish is still "En
   * espera": a payment goes back to the question ("Enviar y cobrar" / "Quitar y cobrar") instead,
   * so the bill never closes with a held dish charged and unsent.
   */
  onHeldBeforeClose?: (() => void) | undefined;
}

/**
 * Paying an order (#173): one payment at a time on one check, cash or card typed by hand. Each
 * payment is saved on the tablet like a dish, so it works with no network. Charging less than
 * what is due leaves the rest for another payment, which is how a bill is paid in parts or
 * with two methods. After each payment the sheet says the change to give back.
 */

// A counter pays first: what the kitchen never got is sent now, then the receipt prints.
const SAYS: Says = {
  kitchenFailed: T.kitchenFailed,
  kitchenUnprinted: S.pos.ticket.unprinted,
  printFailure: printFailureText,
  error: messageOf,
};

/**
 * The receipt of an order the last payment just closed: it prints once on its own, and a
 * printer that fails leaves the close as it is with a button to try again.
 */
export function ClosedNotice({
  orderId,
  hasTable,
  onClean,
}: {
  orderId: string;
  hasTable: boolean;
  /** Called once the kitchen step and the receipt ended with nothing to tell the cashier. */
  onClean?: () => void;
}) {
  const commands = useOrderCommands();
  const pos = usePosContext();
  const mayPrint = pos !== null && hasPermission(pos.permissions, 'pos.pay');
  const [state, setState] = useState<ReceiptState>(mayPrint ? 'printing' : 'none');
  const started = useRef(false);
  const [kitchen, setKitchen] = useState<string | null>(null);
  // What already went: a retry redoes only the step that failed, never a receipt that came out.
  const done = useRef({ kitchen: false, receipt: false });
  const print = (run: OrderCommands) => {
    setState('printing');
    setKitchen(null);
    void closeSteps(run, orderId, mayPrint, done.current, SAYS, setKitchen).then((result) => {
      setKitchen(result.kitchen);
      setState(result.receipt);
      if (result.kitchen === null && (result.receipt === 'ok' || result.receipt === 'none')) {
        onClean?.();
      }
    });
  };
  useEffect(() => {
    if (commands === null || started.current) return;
    started.current = true;
    print(commands);
  }, [commands]);
  return (
    <div className="pos-closed" data-testid="closed-notice">
      <p className="pos-closed-line">
        <Icon name="check" />
        {hasTable ? T.closed : T.closedTakeout}
      </p>
      {kitchen !== null && (
        <p className="pos-receipt-note is-bad" role="alert">
          {kitchen}
        </p>
      )}
      {/* #1179, #1182, #1183: nothing is reserved. The sheet sits on the bottom edge while it
          shows this notice (pay.css), so whatever shows up grows it upward and "Listo" stays. */}
      <div className="pos-receipt-live">
        {state === 'printing' && (
          <p className="pos-receipt-note" role="status">
            {T.receiptPrinting}
          </p>
        )}
        {state === 'ok' && (
          <p className="pos-receipt-note" role="status">
            {T.receiptPrinted}
          </p>
        )}
        {/* #1148: dishes sent without a ticket stay warned, and there is nothing to retry for them. */}
        {(typeof state === 'object' || (kitchen !== null && !done.current.kitchen)) &&
          state !== 'printing' && (
            <>
              {typeof state === 'object' && (
                <p className="pos-receipt-note is-bad" role="alert">
                  {T.receiptFailed(state.failed)}
                </p>
              )}
              <button
                type="button"
                className="btn btn-outline btn-pos"
                onClick={() => {
                  if (commands !== null) print(commands);
                }}
              >
                {T.receiptRetry}
              </button>
            </>
          )}
      </div>
    </div>
  );
}

export function PaySheet({
  order,
  sendNote = null,
  onClose,
  onLeaveClosed,
  origins = null,
  onHeldBeforeClose,
}: PaySheetProps) {
  const commands = useOrderCommands();
  // TM-2151 (proposed, recommended default (waiter loop r130)): opening Cobrar asks the server
  // for what changed at once (a push and a pull) instead of waiting up to 5 seconds for the next
  // one, so a payment another tablet just took shows before this one charges again. Nothing waits
  // for it: offline, or slow, the sheet works as always.
  useEffect(() => {
    localSync.syncNow().catch(() => undefined);
  }, []);
  const [done, setDone] = useState<{ payment: Payment; order: Order; quick: boolean } | null>(null);
  const [round, setRound] = useState(0);
  const [clean, setClean] = useState(false);
  const current = done?.order ?? order;
  // TM-1319: a part payment taken back on this sheet asks for the payment again, once the order
  // on screen shows it reversed (the form reads what is due when it opens).
  const [undone, setUndone] = useState<string | null>(null);
  useEffect(() => {
    if (undone === null) return;
    if (!(order.payments ?? []).some((p) => p.id === undone && p.reversal != null)) return;
    setUndone(null);
    setDone(null);
    setRound((n) => n + 1);
  }, [undone, order]);
  // #1136: "Exacto" that closed the check, with the receipt out and nothing to tell: the cashier
  // sees "Cuenta cerrada" for a moment and is back on Mesas with no "Listo" tap.
  const autoLeave =
    done !== null &&
    done.quick &&
    done.order.status === 'closed' &&
    (done.payment.change ?? 0) === 0 &&
    // TM-1907: a sale with a number to tell the guest stays until "Listo".
    pickupTitle(done.order) === null;
  // The latest onClose, so a screen that rebuilds its handler never restarts the wait.
  // TM-1549: a bill this sheet closed may not be closed yet on the screen under it (its database
  // reads answer later): the screen then still has the plain `onClose`, which only drops the sheet
  // and leaves the closed bill with a second "Listo" and a second receipt. Leaving a closed bill
  // is the screen's `onLeaveClosed` whenever it gave one.
  const leaveTo = done?.order.status === 'closed' ? (onLeaveClosed ?? onClose) : onClose;
  // #1610: a card payment is undone on this sheet only, until "Listo".
  const finish = () => {
    if (done?.payment.method === 'card') clearUndo();
    leaveTo();
  };
  const leave = useRef(finish);
  leave.current = finish;
  useEffect(() => {
    if (!autoLeave || !clean) return;
    const timer = window.setTimeout(() => {
      leave.current();
    }, AUTO_LEAVE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [autoLeave, clean]);

  if (done !== null) {
    const left = totalDue(payableChecks(done.order).map((check) => check.totals.due));
    const { payment } = done;
    return (
      <Sheet
        title={T.doneTitle}
        subtitle={formatCentavos(cappedSum([payment.amount, payment.tip ?? 0] as Centavos[]))}
        onClose={finish}
        footer={
          <>
            {left > 0 && (
              <button
                type="button"
                className={doneButtonClasses(left).rest}
                onClick={() => {
                  setDone(null);
                  setRound((n) => n + 1);
                }}
              >
                {T.payRest}
              </button>
            )}
            {/* #1287: beside "Listo", so the sheet does not grow. */}
            <UndoOnSheet
              paymentId={payment.id}
              onUndone={() => {
                // A bill that closed is open again and the sheet goes; one that never closed
                // asks for the payment again, so a wrong chip is fixed in place. #1610: a card
                // whose terminal failed asks for the payment again in place too, cash first,
                // so the customer's bill is one more tap.
                if (done.order.status === 'closed' && payment.method !== 'card') {
                  (onLeaveClosed ?? onClose)();
                } else setUndone(payment.id);
              }}
            />
            <button type="button" className={doneButtonClasses(left).finish} onClick={finish}>
              {T.finish}
            </button>
          </>
        }
      >
        <div className="pos-paid" role="status">
          {/* TM-1907: the number to call the guest by, big, first. */}
          {pickupTitle(done.order) !== null && (
            <div className="pos-paid-pickup" data-testid="pickup-number">
              <strong>{pickupTitle(done.order)}</strong>
              <span>{T.pickupTell}</span>
            </div>
          )}
          {/* #1610: a tip inside what was charged is always said in words. */}
          {(payment.tip ?? 0) > 0 && (
            <p className="pos-paid-tip" data-testid="paid-tip">
              {T.tipIncluded(formatCentavos(payment.tip ?? 0))}
            </p>
          )}
          {/* TM-2105 (proposed): "Pagó con US$20.00 (17.25)"; the change below is in pesos */}
          {payment.usd != null && (
            <p className="pos-paid-note" data-testid="paid-usd">
              {DOLLARS.paidWith(formatUsd(payment.usd.amount), payment.usd.rate)}
            </p>
          )}
          {payment.method === 'cash' && (payment.change ?? 0) > 0 ? (
            <p className="pos-paid-change" data-testid="change-due">
              {T.giveChange(formatCentavos(payment.change ?? 0))}
            </p>
          ) : payment.method === 'cash' ? (
            <p className="pos-paid-note">{T.exactDone}</p>
          ) : null}
          <p className="pos-paid-note" data-testid="pay-left">
            {left > 0
              ? T.remaining(formatCentavos(left))
              : // A guest's checkout still holds: the table stays open, and the cashier is told (#908).
                activeQrCheckouts(done.order, Date.now()).length > 0
                ? T.allPaidQrOpen
                : T.allPaid}
          </p>
          {/* #1558. TODO: #215 replace this line with the real "Factura" action when CFDI ships. */}
          {left <= 0 && (
            <p className="pos-factura-hint" data-testid="factura-hint">
              {S.pos.ticket.facturaHint}
            </p>
          )}
          {done.order.status === 'closed' && (
            <ClosedNotice
              orderId={done.order.id}
              hasTable={done.order.table_id != null}
              onClean={() => {
                setClean(true);
              }}
            />
          )}
        </div>
      </Sheet>
    );
  }

  return (
    <PayForm
      key={round}
      order={current}
      origins={origins}
      commands={commands}
      sendNote={sendNote}
      onClose={onClose}
      onHeldBeforeClose={onHeldBeforeClose}
      onDone={(payment, next, quick) => {
        setClean(false);
        // #1287: a cash payment can be taken back for 10 seconds, a part payment too (TM-1319);
        // #1610: a card payment for a minute, on this sheet only (a terminal that failed).
        if (payment.method === 'cash' || payment.method === 'card') {
          offerUndo({
            method: payment.method,
            closed: next.status === 'closed',
            orderId: next.id,
            paymentId: payment.id,
            by: payment.created_by,
            label: orderTitle(next),
            tableId: next.table_id ?? null,
            tableLabel: next.table_label ?? null,
            at: Date.parse(payment.created_at),
          });
        }
        setDone({ payment, order: next, quick });
        // TM-2151: the payment goes up and the bill comes back at once, so a payment another
        // tablet took first is told while this one's "Deshacer cobro" still stands. Never waited.
        localSync.syncNow().catch(() => undefined);
      }}
    />
  );
}

interface PayFormProps {
  order: Order;
  commands: ReturnType<typeof useOrderCommands>;
  sendNote: SendNote | null;
  onClose: () => void;
  onDone: (payment: Payment, order: Order, quick: boolean) => void;
  origins: Origins | null;
  /** #2170: `PaySheetProps.onHeldBeforeClose`. */
  onHeldBeforeClose: (() => void) | undefined;
}

function PayForm({
  order: given,
  origins,
  commands,
  sendNote,
  onClose,
  onDone,
  onHeldBeforeClose,
}: PayFormProps) {
  const formId = useId();
  // #1695: the order "Juntar cuentas" saved, until the screen hands this sheet a newer read (any
  // other object than the one the join was made over). Not by `updated_at`: a tablet whose clock
  // runs behind keeps the stored stamp, and the join would never show.
  const [joined, setJoined] = useState<{ order: Order; over: Order } | null>(null);
  const order = joined !== null && joined.over === given ? joined.order : given;
  // TM-1963: dishes sent to Cocina and not marked done, as the table's tile counts them.
  const stations = useStations();
  const kitchenStaff = useKitchenStaff();
  const missing = useMemo(
    () => kitchenMissingOf([order], Date.now(), { stations, kitchen: kitchenStaff }),
    [order, stations, kitchenStaff],
  );
  const checks = useMemo(() => payableChecks(order), [order]);
  const [joining, setJoining] = useState<ReadonlySet<string> | null>(null);
  const [checkId, setCheckId] = useState(checks[0]?.id ?? '');
  const check = checks.find((each) => each.id === checkId) ?? checks[0];
  const [presets, setPresets] = useState<string[]>([]);
  // #1399: the location's card terminals; those in use on the order's day are offered for a card.
  // Null until read: a card payment waits for it, or two terminals would pass as none.
  const [terminalList, setTerminalList] = useState<readonly CardTerminal[] | null>(null);
  // TM-2105 (proposed): the location's dollar rate for the order's business day; null: no
  // "Dólares" (none set, turned off, or another day's)
  // (read again on every sync and write, so a rate turned off takes "Dólares" away at once)
  const usdRate = useDollarRateOn(order.business_date);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const pos = usePosContext();
  // #1954 (proposed, "caja-cerrada"): this tablet's drawer, for the cash asked with none open
  const drawer = useDrawerState(pos?.deviceId ?? null);
  const shiftCommands = useShiftCommands();
  const [drawerAsking, setDrawerAsking] = useState(false);
  const inFlight = useRef(false);
  const amountField = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState(false);
  // The payment a quick-cash tap asked a manager to approve (#1136).
  const quickDraft = useRef<Draft | DollarDraft | null>(null);
  // #880: the check the cashier chose to charge although a guest is paying it by QR.
  const [acked, setAcked] = useState<string | null>(null);
  // #2206 ("dividir-sigue", proposed): the split the check's payments show ("Faltan 2 de 3
  // personas"), read from the order every time, so a reload or another tablet's payment counts.
  const memoryOf = (each: Check, from: Order = order) =>
    rememberedSplit({
      total: each.totals.total,
      due: each.totals.due,
      paid: livePaid(from.payments ?? [], each.id),
      guests: from.guests,
    });
  const memory = check === undefined ? null : memoryOf(check);
  // What the sheet offers now: the remembered share, else what is due.
  const target = memory?.next ?? check?.totals.due ?? 0;
  // The amount the sheet itself filled in: while the cashier leaves it as it is, it follows what
  // the sheet offers when the order changes under it (a payment on another tablet, a dish added,
  // a read that arrives late), so a share that no longer holds is never charged; a share never
  // grows into the whole due on its own (`followTarget`).
  const isShare = memory !== null;
  const filled = useRef<Filled | null>({ amount: target, share: isShare });
  // #2259 (skeptic R1): the share chip tapped ("Entre N", "Faltan 2 de 3"), and on which check:
  // that amount tips itself while that check is the one open.
  const [tappedShare, setTappedShare] = useState<{ checkId: string; amount: number } | null>(null);
  // #1888: an order named for a delivery app opens on that app, any other on Efectivo
  const [form, setForm] = useState<Form>(() => firstForm(order, target));
  // TODO: #2209 test this wiring in the sheet (another tablet pays, a dish is added while open).
  useEffect(() => {
    const was = filled.current;
    filled.current = nextFilled(was, target, isShare);
    setForm((before) => {
      const amountText = followTarget(before.amountText, was, target);
      return amountText === null ? before : { ...before, amountText };
    });
  }, [target, isShare]);
  const app = appOfOrder(order);
  const appRef = app === null ? null : appReference(order, app);
  // #1888 (security review R1): the order renamed on another tablet while the sheet is open: the
  // app's payment follows the new name, or becomes a plain Otro with "Qué es" empty (never cash)
  useEffect(() => {
    setForm((before) => followName(before, app, appRef));
  }, [app, appRef]);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(readTipPresets)
      .then(
        (found) => {
          if (!stopped) setPresets(found);
        },
        () => undefined,
      );
    void localDb()
      .then(readCardTerminals)
      .then(
        (found) => {
          if (!stopped) setTerminalList(found);
        },
        // A list that cannot be read never stops a sale: it is taken as no terminals.
        () => {
          if (!stopped) setTerminalList([]);
        },
      );
    return () => {
      stopped = true;
    };
  }, []);
  // a rate turned off while the sheet is open takes "Dólares" away
  useEffect(() => {
    if (usdRate === null) setForm((before) => withoutDollars(before));
  }, [usdRate]);

  if (check === undefined) {
    return (
      <Sheet title={T.title} onClose={onClose}>
        <p className="pos-paid-note">{T.allPaid}</p>
      </Sheet>
    );
  }
  // Warn, never block: the guest may have walked away and this tablet may be offline.
  const qrHeld = activeQrCheckout(order, check.id, Date.now()) !== null && acked !== check.id;
  const set = (patch: Partial<Form>) => {
    setForm((before) => ({ ...before, ...patch }));
    setError(null);
  };
  // #2259: a guest's share tips that share; any other amount tips the percent of the whole bill,
  // minus the tips already taken (`presetTip`, `guestShares`).
  const checkDue: CheckDue = {
    due: check.totals.due,
    total: check.totals.total,
    tipped: check.totals.tip,
    shares: guestShares({
      tapped: tappedShare?.checkId === check.id ? tappedShare.amount : null,
      remembered: memory?.next ?? null,
    }),
  };
  const offered = terminalsInUse(terminalList ?? [], order.business_date);
  const inUse = terminalList === null ? null : offered.map((t) => t.id);
  // TM-2105 (proposed): "Dólares" is cash in US dollars at the day's rate (`dollars.ts`)
  const inDollars = form.dollars === true && usdRate !== null;
  const draft: Draft | DollarDraft = inDollars
    ? readDollarDraft(form, checkDue, usdRate)
    : readDraft(form, checkDue, inUse);
  const problem = draft.ok
    ? null
    : draft.problem === 'usd_bad'
      ? DOLLARS.usdBad
      : draft.problem === 'cash_short'
        ? T.problems.cash_short(formatCentavos(draft.missing ?? 0))
        : draft.problem === 'reference_bad'
          ? T.referenceBad[form.method]
          : T.problems[draft.problem];
  const amount = parsePesos(form.amountText);
  // What is being charged now (all that is due if unclear): a share tips itself, else the bill.
  const chargedNow =
    amount !== null && amount >= 1 && amount <= check.totals.due ? amount : check.totals.due;
  // #2259: the chips are of the whole bill while this payment is not all of it: said under them.
  const tipOfWhole = partPaid(checkDue) && !isGuestShare(chargedNow, checkDue);
  // The bills follow what is charged (amount plus tip), also while the cash typed is too short.
  const charge = readDraft({ ...form, tenderedText: '' }, checkDue, inUse);
  const need = charge.ok ? charge.charged : (amount ?? 0);

  // #858 (proposed): a tip over 30 % of the check is allowed by a person who may discount, or
  // by a manager's PIN, asked for here before the payment is saved.
  const mayAllowBigTip = pos !== null && hasPermission(pos.permissions, 'pos.discount');
  const needsManager =
    draft.ok && !mayAllowBigTip && isBigTipOn(order, { ...draft.input, checkId: check.id });

  // `using` is the payment a quick-cash tap means (the form has not re-rendered yet).
  const pay = (
    authorizer?: { staffId: string; keys: PinKeys },
    using: Draft | DollarDraft = draft,
    wasQuick = false,
  ): Promise<void> => {
    const draft = using;
    if (!draft.ok || commands === null) {
      authorizer?.keys.proofKey.fill(0);
      return Promise.resolve();
    }
    // #2170: the last check that owes, with a dish "En espera" (a split paid to the end here,
    // "Juntar cuentas", or a dish another tablet held while this sheet was open): ask first.
    if (onHeldBeforeClose !== undefined) {
      authorizer?.keys.proofKey.fill(0);
      quickDraft.current = null;
      onHeldBeforeClose();
      return Promise.resolve();
    }
    // A ref, not the state: two taps in one frame both read the state before it changes, and a
    // part payment (not refused as over-due) would be saved twice.
    if (inFlight.current) {
      authorizer?.keys.proofKey.fill(0);
      return Promise.resolve();
    }
    inFlight.current = true;
    setBusy(true);
    return commands
      .pay(order.id, {
        ...draft.input,
        checkId: check.id,
        ...(authorizer === undefined ? {} : { authorizer }),
      })
      .then(
        (next) => {
          const payment = (next.payments ?? []).at(-1);
          quickDraft.current = null;
          if (payment !== undefined) onDone(payment, next, wasQuick);
          inFlight.current = false;
          setBusy(false);
        },
        (failure: unknown) => {
          setAsking(false);
          // What a tap meant belongs to that attempt only: the next one reads the screen.
          // Proven by big-tip.spec.ts (#1155).
          quickDraft.current = null;
          setError(messageOf(failure));
          inFlight.current = false;
          setBusy(false);
        },
      );
  };

  // #1954 (proposed, "caja-cerrada"): cash with this tablet's drawer closed offers the shift
  const ask = drawerAsk(
    drawer,
    shiftCommands !== null && pos !== null && hasPermission(pos.permissions, 'pos.shift'),
    form.method === 'cash' && form.app === undefined,
  );
  const submit = () => {
    // no drawer open anywhere: the charge waits for the opening above (security review R1),
    // and says nothing about fields it hides (skeptic review R2)
    if (ask === 'nowhere') return;
    quickDraft.current = null;
    setShown(true);
    if (qrHeld) return;
    if (!draft.ok || commands === null || inFlight.current) return;
    if (needsManager) {
      setAsking(true);
      return;
    }
    void pay();
  };

  // #1136: a quick-cash button takes the payment in the same tap (design 6.1): "Exacto" with
  // nothing handed over, or a bill with its change.
  const tap = (tendered: string) => {
    set({ tenderedText: tendered });
    setShown(true);
    if (qrHeld || commands === null || inFlight.current || ask === 'nowhere') return;
    const taken = readDraft({ ...form, tenderedText: tendered }, checkDue, inUse);
    if (!taken.ok) return;
    if (!mayAllowBigTip && isBigTipOn(order, { ...taken.input, checkId: check.id })) {
      quickDraft.current = taken;
      setAsking(true);
      return;
    }
    void pay(undefined, taken, true);
  };

  // TM-2105 (proposed, design 6.1): a US bill takes the payment in the same tap, as a peso bill
  const tapUsd = (cents: number) => {
    const usdText = `${String(Math.floor(cents / 100))}.${String(cents % 100).padStart(2, '0')}`;
    set({ usdText });
    setShown(true);
    if (usdRate === null || qrHeld || commands === null || inFlight.current || ask === 'nowhere')
      return;
    const taken = readDollarDraft({ ...form, usdText }, checkDue, usdRate);
    if (!taken.ok) return;
    if (!mayAllowBigTip && isBigTipOn(order, { ...taken.input, checkId: check.id })) {
      quickDraft.current = taken;
      setAsking(true);
      return;
    }
    void pay(undefined, taken, true);
  };

  // TODO: #1706 after a check is paid, pick the next unpaid one on its own ("next seat").
  const pick = (each: Check, from: Order = order) => {
    const share = memoryOf(each, from)?.next ?? null;
    const offer = share ?? each.totals.due;
    filled.current = { amount: offer, share: share !== null };
    setTappedShare(null);
    setCheckId(each.id);
    set({
      amountText: pesosText(offer),
      tip: 'none',
      tipText: '',
      tipsByMethod: {},
      tenderedText: '',
    });
  };

  // #1695 "Juntar cuentas": the picked checks split what they owe equally; the sheet then charges
  // the first of them, its part in the amount.
  const join = (ids: readonly string[]) => {
    if (commands === null || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    void commands.groupChecks(order.id, ids).then(
      (next) => {
        setJoined({ order: next, over: given });
        setJoining(null);
        const first = payableChecks(next).find((each) => ids.includes(each.id));
        if (first !== undefined) pick(first, next);
        inFlight.current = false;
        setBusy(false);
      },
      (failure: unknown) => {
        setError(messageOf(failure));
        inFlight.current = false;
        setBusy(false);
      },
    );
  };

  if (asking && pos !== null) {
    return (
      <BigTipSheet
        authority={pos.authority}
        onClose={() => {
          quickDraft.current = null;
          setAsking(false);
        }}
        onApproved={(manager, keys) =>
          pay(
            { staffId: manager.id, keys: { proofKey: keys.proofKey.slice() } },
            quickDraft.current ?? draft,
            quickDraft.current !== null,
          )
        }
      />
    );
  }

  const bills = quickCash(need);
  // #2206: the guest count's chip is marked (never chosen) while nobody has paid this check.
  const suggested = suggestedParts(order.guests, livePaid(order.payments ?? [], check.id).length);

  return (
    <Sheet
      title={T.title}
      subtitle={T.due(formatCentavos(check.totals.due))}
      onClose={onClose}
      action={
        <DrawerAskChip
          ask={ask}
          asking={drawerAsking}
          onAsk={() => {
            setDrawerAsking(true);
          }}
        />
      }
      footer={
        <button
          type="submit"
          form={formId}
          className="btn btn-primary btn-pos pos-submit"
          aria-disabled={!draft.ok || busy || ask === 'nowhere'}
        >
          <span>{T.confirm(formatCentavos(draft.ok ? draft.charged : need))}</span>
        </button>
      }
    >
      <form
        id={formId}
        className="pos-item-form pos-pay"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {sendNote !== null && sendNote.tone !== 'ok' && (
          <p
            className={`pos-receipt-note ${sendNote.tone === 'bad' ? 'is-bad' : 'is-warn'}`}
            role="status"
            data-testid="pay-send-note"
          >
            {sendNote.brief ?? sendNote.text}
          </p>
        )}
        {missing > 0 && (
          // TM-1963: the guest asked for the bill with a dish still in Cocina; nothing is blocked.
          <p className="pos-kitchen-missing" role="status" data-testid="pay-kitchen-missing">
            {T.kitchenMissing(missing)}
          </p>
        )}
        {qrHeld && (
          <div className="pos-reopened pos-qr-note" role="alert" data-testid="qr-warning">
            <span>{S.pos.qr.warn}</span>
            <button
              type="button"
              className="btn btn-outline btn-pos"
              onClick={() => {
                setAcked(check.id);
              }}
            >
              {S.pos.qr.warnGo}
            </button>
            <button type="button" className="btn btn-outline btn-pos" onClick={onClose}>
              {S.pos.qr.warnWait}
            </button>
          </div>
        )}
        {checks.length > 1 && (
          <CheckChips
            order={order}
            origins={origins}
            checks={checks}
            current={check.id}
            onPick={pick}
            joining={joining}
            onJoining={setJoining}
            busy={busy}
            onJoin={join}
          />
        )}

        <div className="pos-group pos-pay-lean" role="radiogroup" aria-label={T.method}>
          <div className="pos-label">
            <span>{T.method}</span>
          </div>
          <div className="pos-methods">
            {app !== null && (
              // #1888: the delivery app, first: an "Otro" payment that says the app
              <label className="pos-method">
                <input
                  type="radio"
                  name={`${formId}-method`}
                  checked={form.app === app}
                  onChange={() => {
                    setForm((before) => pickApp(before, app, appRef ?? app));
                    setError(null);
                  }}
                />
                <span>{app}</span>
              </label>
            )}
            {(['cash', 'card', 'transfer', 'other'] as const).map((method) => (
              <label key={method} className="pos-method">
                <input
                  type="radio"
                  name={`${formId}-method`}
                  checked={form.method === method && form.app === undefined && !inDollars}
                  onChange={() => {
                    // A reference belongs to its method: a card's last digits must not pass as a key.
                    // #1610: so does a tip: a card's 15 % never rides into a cash chip.
                    setForm((before) => withoutDollars(switchMethod(before, method)));
                    setError(null);
                  }}
                />
                <span>{T.methodNames[method]}</span>
              </label>
            ))}
            {/* TM-2105 (proposed): only while the day's dollar rate is set */}
            {usdRate !== null && (
              <label className="pos-method">
                <input
                  type="radio"
                  name={`${formId}-method`}
                  checked={inDollars}
                  onChange={() => {
                    setForm((before) => pickDollars(before));
                    setError(null);
                  }}
                />
                <span>{DOLLARS.method}</span>
              </label>
            )}
          </div>
        </div>

        {form.method === 'card' && offered.length > 1 && (
          <div className="pos-group pos-pay-lean" role="radiogroup" aria-label={T.terminal}>
            <div className="pos-label">
              <span>{T.terminal}</span>
            </div>
            <div className="pos-methods" data-testid="card-terminals">
              {offered.map((each) => (
                <label key={each.id} className="pos-method">
                  <input
                    type="radio"
                    name={`${formId}-terminal`}
                    checked={form.terminalId === each.id}
                    onChange={() => {
                      set({ terminalId: each.id });
                    }}
                  />
                  <span>{each.name}</span>
                </label>
              ))}
            </div>
          </div>
        )}

        <div className="pos-group pos-pay-row pos-pay-lean pos-pay-amount">
          <label className="pos-label" htmlFor={`${formId}-amount`}>
            <span>{T.amount}</span>
            <em>{T.amountHint}</em>
          </label>
          <div className="pos-money-row">
            <span className="pos-money">
              <span aria-hidden="true">$</span>
              <input
                id={`${formId}-amount`}
                ref={amountField}
                className="pos-input"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={form.amountText}
                onChange={(event) => {
                  set({ amountText: event.target.value });
                }}
              />
            </span>
            <button
              type="button"
              className="pos-chip"
              onClick={() => {
                set({ amountText: pesosText(check.totals.due) });
              }}
            >
              {T.all}
            </button>
          </div>
          <div className="pos-quick pos-divide" role="group" aria-label={T.divide}>
            <span className="pos-divide-label">{T.divide}</span>
            {/* #2206 ("dividir-sigue", proposed): after a share is paid, who is left and what
                each pays, chosen when the sheet opens; the chips below still divide the rest. */}
            {memory !== null && (
              <button
                type="button"
                className="pos-chip pos-divide-left"
                data-testid="divide-left"
                aria-pressed={amount === memory.next}
                onClick={() => {
                  filled.current = { amount: memory.next, share: true };
                  setTappedShare({ checkId: check.id, amount: memory.next });
                  set({ amountText: pesosText(memory.next) });
                }}
              >
                {T.divideLeft(memory.left, memory.parts, formatCentavos(memory.next), memory.even)}
              </button>
            )}
            {divideChips(order.guests).map((parts) => (
              <button
                key={parts}
                type="button"
                className={`pos-chip pos-divide-part${parts === suggested ? ' is-suggested' : ''}`}
                onClick={() => {
                  const share = firstShare(check.totals.due, parts);
                  setTappedShare({ checkId: check.id, amount: share });
                  set({ amountText: pesosText(share) });
                }}
              >
                {T.divideBy(parts)}
                <small>{formatCentavos(firstShare(check.totals.due, parts))}</small>
              </button>
            ))}
            <button
              type="button"
              className="pos-chip"
              onClick={() => {
                amountField.current?.focus();
                amountField.current?.select();
              }}
            >
              {T.otherAmount}
            </button>
          </div>
        </div>

        {/* #1888: an app's payment takes no tip: the app never pays one to the restaurant, and a
            tip here would be drawer cash owed to the waiter. */}
        {!takesNoTip(form) && (
          <div className="pos-group pos-pay-tip pos-pay-lean" role="group" aria-label={T.tip}>
            <div className="pos-label">
              <span>{T.tip}</span>
            </div>
            <div className="pos-quick">
              <button
                type="button"
                className="pos-chip"
                aria-pressed={form.tip === 'none'}
                onClick={() => {
                  set({ tip: 'none' });
                }}
              >
                {T.noTip}
              </button>
              {presets.map((percent) => (
                <button
                  key={percent}
                  type="button"
                  className="pos-chip"
                  aria-pressed={form.tip === percent}
                  onClick={() => {
                    set({ tip: percent });
                  }}
                >
                  {`${Number(percent)}%`}
                  <small>{formatCentavos(presetTip(percent, chargedNow, checkDue))}</small>
                </button>
              ))}
              <button
                type="button"
                className="pos-chip"
                aria-pressed={form.tip === 'other'}
                onClick={() => {
                  set({ tip: 'other' });
                }}
              >
                {T.otherTip}
              </button>
            </div>
            {/* #2259 ("propina-total"): the printed Cuenta and the chips agree on the same "15%". */}
            {tipOfWhole && (
              <p className="pos-pay-tip-base" data-testid="tip-base">
                {T.tipBase(
                  presets.includes(form.tip) ? `${Number(form.tip)}%` : null,
                  formatCentavos(check.totals.total),
                  check.totals.tip > 0 ? formatCentavos(check.totals.tip) : null,
                )}
              </p>
            )}
            {/* #1610: a tip in the total is said in words before the cashier charges it. */}
            {draft.ok && draft.input.tip > 0 && (
              <p className="pos-pay-sum" data-testid="pay-sum">
                {T.sumWithTip(
                  formatCentavos(draft.input.amount),
                  formatCentavos(draft.input.tip),
                  formatCentavos(draft.charged),
                )}
              </p>
            )}
            {form.tip === 'other' && (
              <TipAmountField
                value={form.tipText}
                onChange={(text) => {
                  set({ tipText: text });
                }}
              />
            )}
          </div>
        )}

        <OpenDrawerInline
          state={drawer}
          ask={ask}
          asking={drawerAsking}
          onOpen={(cents) => shiftCommands?.open(cents) ?? Promise.resolve()}
          early={<EarlyCashRow deviceId={pos?.deviceId ?? null} />}
        />
        {ask === 'nowhere' ? null : inDollars ? (
          <DollarPay
            rate={usdRate}
            charged={need}
            usdText={form.usdText ?? ''}
            draft={draft as DollarDraft}
            busy={busy}
            onType={(usdText) => {
              set({ usdText });
            }}
            onBill={tapUsd}
          />
        ) : form.method === 'cash' ? (
          <div className="pos-group pos-pay-row pos-pay-cash">
            <label className="pos-label" htmlFor={`${formId}-tendered`}>
              <span>{T.tendered}</span>
              <em>{T.tenderedHint}</em>
            </label>
            <span className="pos-money">
              <span aria-hidden="true">$</span>
              <input
                id={`${formId}-tendered`}
                className="pos-input"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={form.tenderedText}
                onChange={(event) => {
                  set({ tenderedText: event.target.value });
                }}
              />
            </span>
            <div className="pos-quick pos-quick-cash">
              <button
                type="button"
                className="pos-chip"
                aria-disabled={busy}
                onClick={() => {
                  tap('');
                }}
              >
                {T.exact}
              </button>
              {bills.map((cents) => (
                <button
                  key={cents}
                  type="button"
                  className="pos-chip"
                  aria-disabled={busy}
                  onClick={() => {
                    tap(pesosText(cents));
                  }}
                >
                  {formatCentavos(cents)}
                </button>
              ))}
            </div>
            <p className="pos-change" role="status" data-testid="change-preview">
              {draft.ok ? (
                draft.change !== null && draft.change > 0 ? (
                  <>
                    {T.change} <b>{formatCentavos(draft.change)}</b>
                  </>
                ) : (
                  T.noChange
                )
              ) : draft.problem === 'cash_short' ? (
                // #1924: the greyed Cobrar says why, before anybody taps it.
                <span data-testid="cash-short">{T.short(formatCentavos(draft.missing ?? 0))}</span>
              ) : null}
            </p>
          </div>
        ) : form.app !== undefined ? (
          // #1888: nothing to type: the app pays later and no cash reaches the drawer
          <p className="pos-group pos-pay-row pos-paid-note" data-testid="app-pays">
            {T.appPays}
          </p>
        ) : (
          <div className="pos-group pos-pay-row">
            <label className="pos-label" htmlFor={`${formId}-ref`}>
              <span>{T.referenceLabel[form.method]}</span>
              {/* #1610: Cobrar here only writes down a payment the terminal already took. */}
              {form.method === 'card' && <em data-testid="card-first">{T.cardFirst}</em>}
            </label>
            <input
              id={`${formId}-ref`}
              className="pos-input"
              type="text"
              autoComplete="off"
              maxLength={form.method === 'card' ? 20 : 30}
              // #1770: a transfer or other payment needs its reference (D21: a card's is optional)
              aria-required={form.method !== 'card'}
              value={form.reference}
              onChange={(event) => {
                set({ reference: event.target.value });
              }}
            />
          </div>
        )}

        {(error !== null || (shown && problem !== null)) && (
          <p className="pos-ticket-error pos-pay-error" role="alert">
            <span>{error ?? problem}</span>
          </p>
        )}
      </form>
    </Sheet>
  );
}
