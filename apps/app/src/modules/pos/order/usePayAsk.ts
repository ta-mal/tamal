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
 */
export function usePayAsk({
  order,
  canSell,
  noTable,
  unsentCount,
  sending,
  sendNote,
  sendAll,
  paying,
  setPaying,
  showBill,
  payAfterSend,
}: {
  order: Order | null;
  canSell: boolean;
  /** #1594: Venta rápida or Para llevar: Cobrar sends the dishes and opens the pay sheet. */
  noTable: boolean;
  unsentCount: number;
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
  const mustAsk = order?.status === 'open' && canSell && unsentCount > 0;

  /** Ends an "Enviar y cobrar" that is still waiting for its send. */
  const disarm = useCallback(() => {
    payAfterSend.current = false;
    setArmed(null);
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
    const goOn = noTable && mustAsk && refused.current;
    refused.current = false;
    setPaySend(noTable && mustAsk && !goOn);
    if (goOn) setPaying(true);
    else if (mustAsk && noTable) startSend({ kind: 'pay' });
    else if (mustAsk) setAsking({ kind: 'pay' });
    else setPaying(true);
  }, [armed, sending, mustAsk, noTable, startSend, setPaying, disarm]);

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
    if (paying && mustAsk && !noTable) {
      setPaying(false);
      setAsking({ kind: 'pay' });
    }
  }, [order, paying, mustAsk, noTable, setPaying]);

  const sendAndGo = useCallback(() => {
    if (asking === null) return;
    startSend(asking);
  }, [asking, startSend]);

  const goAnyway = useCallback(() => {
    const wanted = asking;
    setAsking(null);
    if (wanted?.kind === 'bill') showBill(wanted.check);
    else setPaying(true);
  }, [asking, setPaying, showBill]);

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
  }, [armed, sending, sendNote, unsentCount, order, noTable, disarm, setPaying, showBill]);

  return { asking, ask, askBill, sendAndGo, goAnyway, dismiss, disarm, paySend };
}
