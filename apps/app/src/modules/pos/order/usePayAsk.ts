import { type Order } from '@tamal/api-client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SendNote } from '../useOrderActions';

/**
 * #1194: Cobrar with dishes nobody sent asks once ("Hay 2 platillos sin enviar": "Enviar y
 * cobrar" or "Cobrar sin enviar"). With nothing unsent, Cobrar opens the pay sheet at once (#1153).
 * "Enviar y cobrar" sends everything (a printer that did not answer still marks the dishes sent,
 * #1146) and opens the pay sheet when the send was clean; a send note that needs reading (a ticket
 * that did not come out, a refusal) keeps the cashier on the order, where it is said.
 */
export function usePayAsk({
  order,
  canSell,
  unsentCount,
  sending,
  sendNote,
  sendAll,
  paying,
  setPaying,
  payAfterSend,
}: {
  order: Order | null;
  canSell: boolean;
  unsentCount: number;
  sending: boolean;
  sendNote: SendNote | null;
  sendAll: () => void;
  paying: boolean;
  setPaying: (paying: boolean) => void;
  /** Set while "Enviar y cobrar" is waiting for its send: the screen does not leave on the send. */
  payAfterSend: { current: boolean };
}) {
  const [asking, setAsking] = useState(false);
  const [armed, setArmed] = useState(false);
  const sawSending = useRef(false);
  const checked = useRef(false);
  const mustAsk = order?.status === 'open' && canSell && unsentCount > 0;

  /** Ends an "Enviar y cobrar" that is still waiting for its send. */
  const disarm = useCallback(() => {
    payAfterSend.current = false;
    setArmed(false);
  }, [payAfterSend]);

  /** Cobrar from the order screen. */
  const ask = useCallback(() => {
    // Our own send is still out: a second tap changes nothing, the pay sheet follows it.
    if (armed && sending) return;
    disarm();
    if (mustAsk) setAsking(true);
    else setPaying(true);
  }, [armed, sending, mustAsk, setPaying, disarm]);

  // Cobrar from the table's sheet opens the order with the pay sheet up: once the order is
  // known, unsent dishes turn it into the question before the sheet is painted.
  useLayoutEffect(() => {
    if (checked.current || order === null) return;
    checked.current = true;
    if (paying && mustAsk) {
      setPaying(false);
      setAsking(true);
    }
  }, [order, paying, mustAsk, setPaying]);

  const sendAndPay = useCallback(() => {
    setAsking(false);
    sawSending.current = false;
    payAfterSend.current = true;
    setArmed(true);
    sendAll();
  }, [sendAll, payAfterSend]);

  const payAnyway = useCallback(() => {
    setAsking(false);
    setPaying(true);
  }, [setPaying]);

  const dismiss = useCallback(() => {
    setAsking(false);
  }, []);

  useEffect(() => {
    if (!armed) return;
    if (sending) {
      sawSending.current = true;
      return;
    }
    if (!sawSending.current) return;
    // The send ended. A note that needs reading, or an order another tablet closed or cancelled
    // meanwhile, keeps the cashier here. The order screen's own Enviar or Cobrar ends the wait.
    if ((sendNote !== null && sendNote.tone !== 'ok') || order?.status !== 'open') disarm();
    else if (unsentCount === 0) {
      disarm();
      setPaying(true);
    }
  }, [armed, sending, sendNote, unsentCount, order, disarm, setPaying]);

  return { asking, ask, sendAndPay, payAnyway, dismiss, disarm };
}
