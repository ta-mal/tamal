import type { Order, QrRefundState } from '@tamal/api-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { qrPayments } from '../../../local/qrPay';
import { readQrRefund } from '../../../local/qrRefund';
import { usePosContext } from '../PosContext';
import { mergeRead, waitingOn } from './qrRefundStates';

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
  // Which ask came last for each payment, and how many asks there have been: a read that
  // started before an ask is older than it and must not replace it (#935).
  const askedAt = useRef(new Map<string, number>());
  const asks = useRef(0);
  const waiting = waitingOn(states, ids === '' ? [] : ids.split(','));

  useEffect(() => {
    if (read === null || ids === '') return;
    const run = { stopped: false };
    const startedAt = asks.current;
    const list = ids.split(',');
    void (async () => {
      const results = new Map<string, QrRefundState | null>();
      for (const id of list) {
        try {
          const refund = await readQrRefund(read, id);
          // `refunded` reads as asked: the reversal arrives in the next pull.
          results.set(id, refund === null ? null : refund.state);
        } catch {
          // Unknown for now (offline): no entry, so what was known stays.
        }
      }
      if (run.stopped) return;
      const asked = new Set(list.filter((id) => (askedAt.current.get(id) ?? 0) > startedAt));
      setStates((before) => mergeRead(before, results, list, asked));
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
    asks.current += 1;
    askedAt.current.set(paymentId, asks.current);
    setStates((before) => new Map(before).set(paymentId, 'requested'));
  }, []);
  return useMemo(() => ({ states, asked }), [states, asked]);
}
