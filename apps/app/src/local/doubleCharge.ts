import type { Order, Payment } from '@tamal/api-client';

/**
 * TM-2151 (proposed, recommended default (waiter loop r130)): a check charged twice. Two tablets
 * charge the same bill seconds apart; the server keeps both payments and flags the order
 * `sync_conflict`. This names the extra payment, by the server's rule
 * (`tamal_pos_core.double_charge`, shared cases `vectors/double_charge.json`): a payment is extra
 * when the live payments of its check taken before it (by `created_at`, then by id) already
 * covered the check's total. A partial overpay names none (taking it back would leave the bill
 * owing), nor does a check with nothing to pay. It reads the merged order only, never the order
 * of arrival, so every tablet names the same payment.
 */
export interface DoubleCharge {
  checkId: string;
  /** The extra payment: its taker may take it back by id ("Deshacer mi cobro"). */
  payment: Payment;
  /** The payment that had already covered the check. */
  first: Payment;
}

function earlier(a: Payment, b: Payment): number {
  const at = Date.parse(a.created_at) - Date.parse(b.created_at);
  if (at !== 0) return at;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The extra payments of `order` as merged now, in the order they were taken. */
export function doubleCharges(order: Order): DoubleCharge[] {
  const totals = new Map(order.checks.map((check) => [check.id, check.totals.total]));
  const live = new Map<string, Payment[]>();
  for (const payment of order.payments ?? []) {
    if (payment.reversal != null || !totals.has(payment.check_id)) continue;
    const list = live.get(payment.check_id) ?? [];
    list.push(payment);
    live.set(payment.check_id, list);
  }
  const found: DoubleCharge[] = [];
  for (const [checkId, payments] of live) {
    const total = totals.get(checkId) ?? 0;
    if (total <= 0) continue;
    let paid = 0;
    let first: Payment | null = null;
    for (const payment of [...payments].sort(earlier)) {
      if (first !== null) {
        found.push({ checkId, payment, first });
        continue;
      }
      paid += payment.amount; // integer centavos, each within the contract's cap
      if (paid >= total) first = payment;
    }
  }
  return found.sort((a, b) => earlier(a.payment, b.payment));
}

/** What the extra payment took from the guest, tip included, in centavos. */
export function chargedOf(each: DoubleCharge): number {
  return each.payment.amount + (each.payment.tip ?? 0);
}
