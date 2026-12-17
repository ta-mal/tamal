import type { Order, OrderEvent, Payment } from '@tamal/api-client';
import { onServerClock } from './serverClock';

/**
 * Pay at the table by QR (#880), as the tablet reads it off the order. Only the server writes the
 * `qr_checkout_*` events and the `qr` payment (contract 5.10, section 9). Nothing here works out
 * an amount: the checkout's amounts are the event's, the check's are the document's.
 */

export interface QrCheckout {
  checkoutId: string;
  checkId: string;
  /** What the checkout charges the check, without the tip. */
  amount: number;
  tip: number;
  /** Epoch ms after which the checkout no longer holds. */
  holdUntil: number;
  /**
   * The payment is in the order but the provider has not confirmed the capture yet (no ended
   * event): the check reads paid, and must not be closed until the checkout ends.
   */
  capturing: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

interface StartedFact extends Omit<QrCheckout, 'capturing'> {
  at: number;
}

function startedOf(event: OrderEvent): StartedFact | null {
  const data: unknown = event.data;
  if (event.kind !== 'qr_checkout_started' || !isRecord(data)) return null;
  const { checkout_id: checkoutId, check_id: checkId, amount, tip, hold_until: hold } = data;
  const at = Date.parse(event.at);
  const holdUntil = typeof hold === 'string' ? Date.parse(hold) : Number.NaN;
  if (
    typeof checkoutId !== 'string' ||
    typeof checkId !== 'string' ||
    typeof amount !== 'number' ||
    typeof tip !== 'number' ||
    Number.isNaN(holdUntil) ||
    Number.isNaN(at)
  ) {
    return null;
  }
  return { checkoutId, checkId, amount, tip, holdUntil, at };
}

function endedId(event: OrderEvent): string | null {
  const data: unknown = event.data;
  if (event.kind !== 'qr_checkout_ended' || !isRecord(data)) return null;
  return typeof data.checkout_id === 'string' ? data.checkout_id : null;
}

/** The QR payments still standing (not reversed). */
export function qrPayments(order: Order): Payment[] {
  return (order.payments ?? []).filter((p) => p.method === 'qr' && p.reversal == null);
}

/**
 * The QR checkout of a check that is in progress: started, never ended, and either its hold has
 * not passed or its payment is already in the order (capturing). Null when none.
 */
export function activeQrCheckout(
  order: Order,
  checkId: string,
  tabletNowMs: number,
): QrCheckout | null {
  // The hold is the server's time: read it on the server's clock (#908).
  const nowMs = onServerClock(tabletNowMs);
  const events = order.events ?? [];
  const ended = new Set(events.map(endedId).filter((id): id is string => id !== null));
  const live = qrPayments(order).filter((p) => p.check_id === checkId);
  let found: QrCheckout | null = null;
  for (const event of events) {
    const fact = startedOf(event);
    if (fact?.checkId !== checkId || ended.has(fact.checkoutId)) continue;
    const capturing = live.some((p) => Date.parse(p.created_at) >= fact.at);
    if (!capturing && fact.holdUntil <= nowMs) continue;
    if (found !== null && found.holdUntil >= fact.holdUntil) continue;
    found = {
      checkoutId: fact.checkoutId,
      checkId: fact.checkId,
      amount: fact.amount,
      tip: fact.tip,
      holdUntil: fact.holdUntil,
      capturing,
    };
  }
  return found;
}

/** Every check of the order with a QR checkout in progress. */
export function activeQrCheckouts(order: Order, nowMs: number): QrCheckout[] {
  const found: QrCheckout[] = [];
  for (const check of order.checks) {
    const active = activeQrCheckout(order, check.id, nowMs);
    if (active !== null) found.push(active);
  }
  return found;
}

/** "Cobrado dos veces": a check of the split paid more than it owes. */
export function isOverpaid(order: Order): boolean {
  // #1054: also the whole order paid past what it owes (money a dropped check holds). A check of
  // the split paid past its own total still counts even when another owes: Cobrar takes that
  // credit off the other (`netDues`), but a person must see it and refund before the table closes.
  return (
    order.totals.due < 0 ||
    // A dropped check with nothing left on it holds credit; one that still owes does not.
    order.checks.some(
      (check) =>
        (check.in_split !== false || check.totals.total > 0) &&
        check.totals.paid > check.totals.total,
    )
  );
}

/**
 * The QR payments not told yet, for the toast "Mesa N pagó por QR". `seen` is remembered by the
 * caller; with `announce` false (the first look) payments are only remembered.
 */
export function newQrPayments(
  orders: readonly Order[],
  seen: Set<string>,
  announce: boolean,
): { paymentId: string; tableLabel: string | null }[] {
  const fresh: { paymentId: string; tableLabel: string | null }[] = [];
  for (const order of orders) {
    for (const payment of qrPayments(order)) {
      if (seen.has(payment.id)) continue;
      seen.add(payment.id);
      if (announce) fresh.push({ paymentId: payment.id, tableLabel: order.table_label ?? null });
    }
  }
  return fresh;
}
