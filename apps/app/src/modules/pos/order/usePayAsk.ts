import { type Order } from '@tamal/api-client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SendNote } from '../useOrderActions';

/** How long a bill waits for the order on screen to show a send that saved (#1322). */
const BILL_GRACE_MS = 3_000;

/** What the waiter asked for while dishes were unsent: the pay sheet, or the bill (#1214). */
export type UnsentAsk = { kind: 'pay' } | { kind: 'bill'; check?: { id: string; seq: number } };

/**
 * #1194: Cobrar with dishes nobody sent asks once ("Hay 2 platillos sin enviar": "Enviar y
 * cobrar" or "Cobrar sin enviar"). With nothing unsent, Cobrar opens the pay sheet at once (#1153).
 * "Enviar y cobrar" sends everything (a printer that did not answer still marks the dishes sent,
 * #1146) and opens the pay sheet when the send was clean; a send note that needs reading (a ticket
 * that did not come out, a refusal) keeps the cashier on the order, where it is said.
 *
 * #1214: Cuenta asks the same way ("Enviar y ver cuenta" or "Ver cuenta sin enviar") and, after a
 * clean send, opens the bill.
 *
 * #1594: an order with no table (Venta rápida, Para llevar) never asks: Cobrar sends the unsent
 * dishes and opens the pay sheet, even when a printer did not answer. A send that saved nothing
 * (a refusal) still keeps the cashier on the order.
 *
 * #1626: a dish nobody sent that ran out is never charged. With one on the order, Cobrar and
 * Cuenta always ask (a counter order too), saying it comes off the bill; whichever answer is
 * tapped takes it off first ("Quitar y cobrar" when nothing else is unsent), then sends or goes
 * on once the order on screen no longer has it. A removal that did not save keeps the cashier
 * on the order, with its error.
 *
 * #2170 (proposed, recommended default, waiter loop r134): with dishes "En espera" the question
 * names them ("Hay 2 platillos en espera · $110.00"): "Enviar y cobrar" sends everything as
 * before; "Quitar y cobrar" takes the held dishes off the bill (and any sold-out one) as unsent
 * dishes, then goes on once the order on screen no longer has them. "Cobrar sin enviar" is not
 * offered for them: a closed bill never sends a held dish (`closeSteps`).
 */
export function usePayAsk({
  order,
  canSell,
  noTable,
  unsentCount,
  held,
  dropHeld,
  soldOut,
  dropSoldOut,
  sending,
  sendNote,
  sendAll,
  paying,
  setPaying,
  showBill,
  payAfterSend,
  kitchenHeld = 0,
}: {
  /**
   * #1837: unsent dishes for a kitchen station while the kitchen reads closed (in pieces; 0 when
   * open). They never go without a manager's allowance, and nobody pays for a dish the kitchen
   * will not make: "Cobrar sin enviar" and a counter's second Cobrar ask "La cocina cerró"
   * first (the send path; in the pay flow that sheet offers only the PIN and "Cancelar"), and
   * the pay sheet opens only once every dish went (or the waiter took the dish off the bill).
   */
  kitchenHeld?: number;
  order: Order | null;
  canSell: boolean;
  /** #1594: Venta rápida or Para llevar: Cobrar sends the dishes and opens the pay sheet. */
  noTable: boolean;
  /** The dishes that can be sent (a sold-out one is not counted here). */
  unsentCount: number;
  /** #2170: the unsent dishes "En espera" "Quitar y cobrar" can take off, in pieces. */
  held: number;
  /** #2170: takes the held dishes (and the sold-out ones) off the order; true once they are off. */
  dropHeld: () => Promise<boolean>;
  /** #1626: the unsent dishes whose dish ran out, in pieces. */
  soldOut: number;
  /** #1626: takes the sold-out unsent dishes off the order; true once they are off. */
  dropSoldOut: () => Promise<boolean>;
  sending: boolean;
  sendNote: SendNote | null;
  sendAll: () => void;
  paying: boolean;
  setPaying: (paying: boolean) => void;
  /** Opens the bill on screen (and prints it); the whole order, or one check of a split. */
  showBill: (check?: { id: string; seq: number }) => void;
  /** Set while "Enviar y cobrar" is waiting for its send: the screen does not leave on the send. */
  payAfterSend: { current: boolean };
}) {
  const [asking, setAsking] = useState<UnsentAsk | null>(null);
  const [armed, setArmed] = useState<UnsentAsk | null>(null);
  const sawSending = useRef(false);
  const checked = useRef(false);
  // #1594: the last counter Cobrar's send did not save its dishes; and whether the note on the
  // order comes from the send this Cobrar started (the pay sheet shows only that one).
  const refused = useRef(false);
  const [paySend, setPaySend] = useState(false);
  const open = order?.status === 'open' && canSell;
  const mustAsk = open && (unsentCount > 0 || soldOut > 0);
  // #1626: a counter order asks too while a sold-out dish is on it (it comes off the bill).
  const counterSends = noTable && !(open && soldOut > 0);
  // #1626: an answer waiting for the sold-out dishes to come off the order (`done` once saved).
  // #2170: `held`: and the dishes "En espera" ("Quitar y cobrar").
  const [dropping, setDropping] = useState<{
    wanted: UnsentAsk;
    send: boolean;
    held: boolean;
    done: boolean;
  } | null>(null);

  /** Ends an "Enviar y cobrar" that is still waiting for its send. */
  const disarm = useCallback(() => {
    payAfterSend.current = false;
    setArmed(null);
    setDropping(null);
  }, [payAfterSend]);

  /** Sends everything, then goes where `wanted` says. */
  const startSend = useCallback(
    (wanted: UnsentAsk) => {
      setAsking(null);
      sawSending.current = false;
      payAfterSend.current = true;
      setArmed(wanted);
      sendAll();
    },
    [sendAll, payAfterSend],
  );

  /** Cobrar from the order screen. */
  const ask = useCallback(() => {
    // Our own send is still out: a second tap changes nothing, the pay sheet follows it.
    if (armed?.kind === 'pay' && sending) return;
    disarm();
    // #1594: an order with no table is paid now: nothing to ask, the dishes go out first. When
    // that send was refused, the next Cobrar goes on to the pay sheet as "Cobrar sin enviar" did
    // (the dishes are then sent when the check closes), so a refusing store never stops a sale.
    const goOn = counterSends && mustAsk && refused.current && kitchenHeld === 0;
    refused.current = false;
    setPaySend(counterSends && mustAsk && !goOn);
    if (goOn) setPaying(true);
    else if (mustAsk && counterSends) startSend({ kind: 'pay' });
    else if (mustAsk) setAsking({ kind: 'pay' });
    else setPaying(true);
  }, [armed, sending, mustAsk, counterSends, kitchenHeld, startSend, setPaying, disarm]);

  /** Cuenta from the order screen (the whole order, or one check of a split). */
  const askBill = useCallback(
    (check?: { id: string; seq: number }) => {
      if (armed?.kind === 'bill' && sending) return;
      disarm();
      const wanted: UnsentAsk = check === undefined ? { kind: 'bill' } : { kind: 'bill', check };
      if (mustAsk) setAsking(wanted);
      else showBill(check);
    },
    [armed, sending, mustAsk, showBill, disarm],
  );

  // Cobrar from the table's sheet opens the order with the pay sheet up: once the order is
  // known, unsent dishes turn it into the question before the sheet is painted.
  useLayoutEffect(() => {
    if (checked.current || order === null) return;
    checked.current = true;
    if (paying && mustAsk && !counterSends) {
      setPaying(false);
      setAsking({ kind: 'pay' });
    }
  }, [order, paying, mustAsk, counterSends, setPaying]);

  /** Opens what was asked for: the pay sheet, or the bill. */
  const go = useCallback(
    (wanted: UnsentAsk) => {
      if (wanted.kind === 'bill') showBill(wanted.check);
      else setPaying(true);
    },
    [setPaying, showBill],
  );

  /**
   * #1626: takes the sold-out dishes off first, then sends (`send`) or goes on. #2170: an answer
   * that does not send ("Quitar y cobrar") takes the held dishes off too.
   */
  const answer = useCallback(
    (wanted: UnsentAsk, send: boolean) => {
      setAsking(null);
      // #1837: a kitchen dish held by the closed kitchen is never charged unasked: "Cobrar sin
      // enviar" opens the sheet (a manager's PIN or "Cancelar") before it goes on. #1875
      // (proposed, chosen by supervisor): "Ver cuenta sin enviar" only shows the bill, no PIN.
      const asks = send || (kitchenHeld > 0 && wanted.kind === 'pay');
      const dropsHeld = !send && held > 0;
      if (soldOut === 0 && !dropsHeld) {
        if (asks) startSend(wanted);
        else go(wanted);
        return;
      }
      const mine = { wanted, send: asks, held: dropsHeld, done: false };
      setDropping(mine);
      void (dropsHeld ? dropHeld() : dropSoldOut()).then((ok) => {
        setDropping((now) => (now !== mine ? now : ok ? { ...mine, done: true } : null));
      });
    },
    [soldOut, kitchenHeld, held, startSend, go, dropSoldOut, dropHeld],
  );

  // #1626: the sold-out dishes (#2170: and the held ones dropped) are off the order on screen:
  // send the rest, or go on.
  // TODO: #1639 a dish that runs out during the drop leaves it waiting (a new Cobrar asks again).
  useEffect(() => {
    if (dropping === null || !dropping.done || soldOut > 0) return;
    if (dropping.held && held > 0) return;
    setDropping(null);
    if (dropping.send && unsentCount > 0) startSend(dropping.wanted);
    else go(dropping.wanted);
  }, [dropping, soldOut, held, unsentCount, startSend, go]);

  const sendAndGo = useCallback(() => {
    if (asking === null) return;
    answer(asking, true);
  }, [asking, answer]);

  const goAnyway = useCallback(() => {
    if (asking === null) return;
    answer(asking, false);
  }, [asking, answer]);

  const dismiss = useCallback(() => {
    setAsking(null);
  }, []);

  useEffect(() => {
    if (armed === null) return;
    if (sending) {
      sawSending.current = true;
      return;
    }
    if (!sawSending.current) return;
    // The send ended. An order another tablet closed or cancelled meanwhile keeps the cashier
    // here. The order screen's own Enviar or Cobrar ends the wait.
    if (order?.status !== 'open') {
      disarm();
      return;
    }
    const bad = sendNote !== null && sendNote.tone !== 'ok';
    if (unsentCount === 0 && soldOut > 0) {
      // #1626: a dish ran out while the rest went: it stays (with its chip) and is not charged
      // unasked; the next Cobrar asks about it.
      disarm();
      return;
    }
    if (unsentCount === 0) {
      disarm();
      // #1322: the dishes went out (a kitchen ticket that did not come out still marks them
      // sent), so the bill the waiter asked for opens, and carries the notice. Cobrar keeps the
      // cashier on the order, where the note needs reading before any cash is taken.
      if (armed.kind === 'bill') showBill(armed.check);
      // #1594: with no table a printer that did not answer never keeps the cashier off the pay
      // sheet (the dishes are sent; the note shows on it).
      else if (!bad || noTable) setPaying(true);
      return;
    }
    const counterPay = armed.kind === 'pay' && noTable;
    if (!bad && !counterPay) return;
    // Dishes still unsent after a failed send: the cashier stays. A bill waits a moment first,
    // in case the order on screen has not caught up with a send that did save.
    // #1594: a counter's Cobrar waits the same moment (the order on screen may not show the
    // dishes sent yet, or the send ended having sent nothing), then the pay sheet opens when
    // they show sent; if they never do, the cashier stays and the next Cobrar goes on.
    if (armed.kind === 'pay' && !noTable) {
      disarm();
      return;
    }
    const timer = setTimeout(() => {
      if (counterPay) refused.current = true;
      disarm();
    }, BILL_GRACE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [armed, sending, sendNote, unsentCount, soldOut, order, noTable, disarm, setPaying, showBill]);

  return {
    asking,
    ask,
    askBill,
    sendAndGo,
    goAnyway,
    dismiss,
    disarm,
    paySend,
    /** #1626: a sold-out dish is being taken off before the answer goes on. */
    dropping: dropping !== null,
  };
}
