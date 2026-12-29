import type { Centavos, Order, OrderEvent } from '@tamal/api-client';
import { vouchedIds } from '../modules/pos/order/allergy';
import { activeQrCheckouts } from './qrPay';

/**
 * #1994 (proposed, recommended default "fuga-gerente", waiter loop r98): "Se fue sin pagar", the
 * tablet's twin of `tamal_pos_core.walkout`. Both sides pass the corte's shared cases
 * (`packages/api-contracts/vectors/shift_report.json`, case `walkouts`).
 *
 * - **Which one counts** (`standingWalkout`): on a bill stored closed that still owes, the
 *   earliest (instant, then id) `walked_out` of its current cycle with an `authorized_by`, that
 *   the server did not mark `unproven` or that a manager vouched for.
 * - **The amount** (`walkoutAmount`): the closed bill's `totals.due` while one stands, up to the
 *   `data.amount` the manager's proof signed (one with no such amount counts for nothing); else
 *   0. The payments taken stay collected and stay sales.
 * - **The sale** (`saleTotal`, `saleTax`): the total less the walkout amount, and the IVA less
 *   its share of IVA in that amount (rounded once, half up). Nothing is charged to the waiter.
 */

/** The highest cycle a `data.cycle` may name (`tamal_contracts.common.MAX_COUNT`). */
const MAX_COUNT = 9999;

/** The cycle an event names in `data.cycle`, or null (missing, a text, a fraction). */
export function eventCycle(event: Pick<OrderEvent, 'data'>): number | null {
  const cycle: unknown = event.data?.cycle;
  if (typeof cycle !== 'number' || !Number.isInteger(cycle)) return null;
  return cycle >= 0 && cycle <= MAX_COUNT ? cycle : null;
}

/** The cycle the order is in: its `reopen_count`, or the highest a `reopened` event started. */
export function currentCycle(order: Pick<Order, 'events' | 'reopen_count'>): number {
  let cycle = order.reopen_count ?? 0;
  for (const event of order.events ?? []) {
    if (event.kind !== 'reopened') continue;
    const started = eventCycle(event);
    if (started !== null && started > cycle) cycle = started;
  }
  return cycle;
}

/**
 * The amount a `walked_out` event's manager allowed (`data.amount`, what the proof signs): whole
 * centavos above 0, else null (missing, a text, a fraction). `walkout_data.walkout_seen`.
 */
export function walkoutSeen(event: Pick<OrderEvent, 'kind' | 'data'>): number | null {
  if (event.kind !== 'walked_out') return null;
  const seen: unknown = event.data?.amount;
  return typeof seen === 'number' && Number.isSafeInteger(seen) && seen > 0 ? seen : null;
}

/** The walkout that counts on `order` (see the module), or null. */
export function standingWalkout(order: Order): OrderEvent | null {
  if (order.status !== 'closed' || order.totals.due <= 0) return null;
  const cycle = currentCycle(order);
  const vouched = vouchedIds(order);
  let found: OrderEvent | null = null;
  let foundAt = 0;
  for (const event of order.events ?? []) {
    if (event.kind !== 'walked_out' || event.authorized_by == null) continue;
    // round 1 (security): only with the amount the manager's proof signed
    if (walkoutSeen(event) === null) continue;
    if (eventCycle(event) !== cycle) continue;
    if (event.unproven === true && !vouched.has(event.id)) continue;
    const at = Date.parse(event.at);
    if (found === null || at < foundAt || (at === foundAt && event.id < found.id)) {
      found = event;
      foundAt = at;
    }
  }
  return found;
}

/**
 * #1994 (design 08 section 5.6): "Se fue sin pagar" is offered on an open bill that owes money
 * and had something sent or paid, while no guest is paying by QR (the store refuses it then).
 */
export function walkoutOffered(order: Order, nowMs: number): boolean {
  if (order.status !== 'open' || order.totals.due <= 0) return false;
  if (activeQrCheckouts(order, nowMs).length > 0) return false;
  const sent =
    (order.lines ?? []).some((l) => l.sent_at != null) ||
    (order.events ?? []).some((e) => e.kind === 'sent');
  return sent || (order.payments ?? []).some((p) => p.reversal == null);
}

/**
 * While a walkout stands: what the closed bill still owes, up to the amount the manager's proof
 * signed (a dish, a reversal or a payment held back after it never leaves the sales on its
 * own). Else 0.
 */
export function walkoutAmount(order: Order): Centavos {
  const event = standingWalkout(order);
  if (event === null) return 0 as Centavos;
  return Math.min(order.totals.due, walkoutSeen(event) ?? 0) as Centavos;
}

/** A standing walkout whose signed amount is not what the bill owes now: a person looks. */
export function walkoutDiffers(order: Order): boolean {
  const event = standingWalkout(order);
  return event !== null && walkoutSeen(event) !== order.totals.due;
}

/** `value` / `whole` rounded half away from zero (Python's `ROUND_HALF_UP`); `whole` above 0. */
function roundedRatio(value: bigint, whole: bigint): bigint {
  const negative = value < 0n;
  const size = negative ? -value : value;
  const rounded = (2n * size + whole) / (2n * whole);
  return negative ? -rounded : rounded;
}

/** The bill's sale: its total less the walkout amount (never below 0). */
export function saleTotal(order: Order): Centavos {
  return Math.max(0, order.totals.total - walkoutAmount(order)) as Centavos;
}

/** The IVA of the bill's sale: its IVA less the share of it in the walkout amount. */
export function saleTax(order: Order): Centavos {
  const { tax, total } = order.totals;
  const walked = Math.min(walkoutAmount(order), total);
  if (walked <= 0) return tax;
  const part = Number(roundedRatio(BigInt(tax) * BigInt(walked), BigInt(total)));
  return Math.max(0, tax - part) as Centavos;
}
