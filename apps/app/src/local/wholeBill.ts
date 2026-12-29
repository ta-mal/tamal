import type { Order } from '@tamal/api-client';
import {
  type Asked,
  askedOf,
  factsOf,
  isWhole,
  type LineFact,
  micro,
  type PaymentFact,
  qtyText,
  SCALE,
  unitShare,
  work,
} from './dishRefund';

/**
 * #1851 (proposed, recommended default "devolver-toda", waiter loop r57): what "Devolver toda la
 * cuenta" gives back, the tablet's twin of `tamal_pos_core.whole_bill.plan`; both pass the
 * `whole_bills` cases of `packages/api-contracts/vectors/dish_refund.json`.
 *
 * - Dishes: every live line with units left worth something: a line sold by the unit its units
 *   not yet back (less the ones a courtesy freed, worth nothing), a weighed (or fractional) line
 *   whole if untouched. A line worth $0.00 is left out. More than 50 lines: no plan.
 * - Money: the dishes' worth by the rule, shared over the payments in the order they were taken:
 *   each takes what is left on it after its whole tip, up to what is still to place; each
 *   payment's whole tip goes back too, unless it already did. Dishes worth more than the payments
 *   have left (an earlier refund was over): no plan.
 */

/** The contract's `DISH_REFUND_ITEMS_MAX`: the most dishes one refund names. */
const ITEMS_MAX = 50;

/** What one payment gives back: its part of the dishes' worth and its whole tip (or 0). */
export interface WholePart {
  paymentId: string;
  amount: number;
  tip: number;
}

/** A whole-bill refund: the dishes every part names, and each payment's part. */
export interface WholePlan {
  items: { lineId: string; qty: string }[];
  parts: WholePart[];
  /** What goes back in all, tips included. */
  total: number;
}

/**
 * The whole-bill refund of the lines (in their order) and payments (in the order they were taken)
 * after the refunds `asked`, or null when there is nothing to give back that way.
 */
export function planWhole(
  lines: ReadonlyMap<string, LineFact>,
  payments: ReadonlyMap<string, PaymentFact>,
  asked: Iterable<Asked>,
): WholePlan | null {
  const ledger = work(lines, payments, asked);
  const items: WholePlan['items'] = [];
  let worth = 0;
  for (const [lineId, line] of lines) {
    const qtyLine = micro(line.qty);
    if (!line.live || line.net === 0 || qtyLine === null || qtyLine <= 0n) continue;
    const done = ledger.done.get(lineId) ?? 0n;
    let qty: bigint;
    if (isWhole(qtyLine)) {
      qty = qtyLine - BigInt(line.free ?? 0) * SCALE - done;
      if (qty <= 0n || !isWhole(qty)) continue;
    } else if (done === 0n) {
      qty = qtyLine;
    } else {
      continue;
    }
    const share = unitShare(line, qtyLine, done, qty);
    if (share === null) continue;
    items.push({ lineId, qty: qtyText(qty) });
    worth += share;
  }
  if (items.length === 0 || items.length > ITEMS_MAX) return null;
  const parts: WholePart[] = [];
  let still = worth;
  for (const [paymentId, pay] of payments) {
    const have = ledger.left.get(paymentId) ?? 0;
    if (pay.reversed || have <= 0) continue;
    const tip = !ledger.tipsBack.has(paymentId) && have >= pay.tip ? pay.tip : 0;
    const amount = Math.min(have - tip, still);
    still -= amount;
    if (amount + tip > 0) parts.push({ paymentId, amount, tip });
  }
  if (still > 0 || parts.length === 0) return null;
  return { items, parts, total: parts.reduce((sum, p) => sum + p.amount + p.tip, 0) };
}

/** `planWhole` of `order`: its lines in their order, its payments by (`created_at`, id). */
// TODO: #2083 a tip-only payment (#2043) gives a part of amount 0 and its tip: prove the server takes it.
export function wholeBillRefund(order: Order): WholePlan | null {
  const { lines, payments } = factsOf(order);
  const taken = [...(order.payments ?? [])].sort(
    (a, b) =>
      Date.parse(a.created_at) - Date.parse(b.created_at) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const ordered = new Map<string, PaymentFact>();
  for (const p of taken) {
    const fact = payments.get(p.id);
    if (fact !== undefined) ordered.set(p.id, fact);
  }
  return planWhole(lines, ordered, askedOf(order));
}
