import type { Order, QrRefundState } from '@tamal/api-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { qrPayments } from '../../../local/qrPay';
import { readQrRefund } from '../../../local/qrRefund';
import { usePosContext } from '../PosContext';

const POLL_MS = 5_000;

export interface QrRefunds {
  /** How the server says each live QR payment's refund stands; a payment never refunded is absent. */
  states: ReadonlyMap<string, QrRefundState>;
  /** The server just took an ask for this payment: it is `requested` until it says otherwise. */
  asked: (paymentId: string) => void;
}

/**
 * The refunds of the order's standing QR payments (#908). The server is asked when the order
 * opens and again every few seconds while one is `requested`, so a refund the provider refused
 * (`failed`) is shown, with the button to ask again, and not only "Reembolso pedido" for as long
 * as the screen stays open. With no network the last known state stays; nothing is saved here.
 */
export function useQrRefunds(order: Order | null): QrRefunds {
  const pos = usePosContext();
  const read = pos?.readRefundQr ?? null;
  const [states, setStates] = useState<ReadonlyMap<string, QrRefundState>>(new Map());
  const [round, setRound] = useState(0);
  const ids =
    order === null
      ? ''
      : qrPayments(order)
          .map((p) => p.id)
          .join(',');
  const known = useRef(states);
  known.current = states;
  const waiting = [...states.values()].includes('requested');

  useEffect(() => {
    if (read === null || ids === '') return;
    // TODO: #935 merge a read into the state (a read in flight can wipe a refund just asked).
    const run = { stopped: false };
    void (async () => {
      const found = new Map<string, QrRefundState>();
      for (const id of ids.split(',')) {
        try {
          const refund = await readQrRefund(read, id);
          // `refunded` reads as asked: the reversal arrives in the next pull.
          if (refund !== null) found.set(id, refund.state);
        } catch {
          // Unknown for now (offline): keep what was known.
          const kept = known.current.get(id);
          if (kept !== undefined) found.set(id, kept);
        }
      }
      if (!run.stopped) setStates(found);
    })();
    return () => {
      run.stopped = true;
    };
  }, [read, ids, round]);

  useEffect(() => {
    if (!waiting) return;
    const t = window.setInterval(() => {
      setRound((n) => n + 1);
    }, POLL_MS);
    return () => {
      window.clearInterval(t);
    };
  }, [waiting]);

  const asked = useCallback((paymentId: string) => {
    setStates((before) => new Map(before).set(paymentId, 'requested'));
  }, []);
  return useMemo(() => ({ states, asked }), [states, asked]);
}
