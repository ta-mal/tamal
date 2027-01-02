import type { Centavos, Order, OrderLine } from '@tamal/api-client';
import { amountLeft as moneyAmountLeft } from '@tamal/money';
import { isPaidInFull } from '../../local/orderDocs';
import { activeQrCheckouts, isOverpaid } from '../../local/qrPay';
import { onServerClock, toTabletClock } from '../../local/serverClock';
import { formatCentavos, S } from '../../strings';

/**
 * What the POS screens read off an order, beyond what the document says outright. Pure
 * functions: no amounts are worked out here (those are the document's, `order.totals`).
 */

/**
 * Where an open order is in its life, as the floor shows it. `qr`: a guest is paying by QR
 * (#880). `settled`: nothing is due, only the close is left.
 */
export type Stage = 'open' | 'bill' | 'paying' | 'qr' | 'qrCapturing' | 'settled';

/** A line still on the order: not voided, and not replaced by a changed version of it. */
export const isLive = (line: OrderLine): boolean => line.void == null && line.superseded_by == null;
export const isSent = (line: OrderLine): boolean => line.sent_at != null;

/** The lines on the order that the kitchen has not received. */
export function unsentLines(order: Order): OrderLine[] {
  return (order.lines ?? []).filter((line) => isLive(line) && !isSent(line));
}

/** The lines someone will pay for. */
export function liveLines(order: Order): OrderLine[] {
  return (order.lines ?? []).filter(isLive);
}

/**
 * The guests asked for the bill: a pre-check was printed and nothing was added since. A dish
 * added afterwards puts the table back to "open", because that bill is no longer the bill.
 */
export function billRequested(order: Order): boolean {
  let printed = Number.NEGATIVE_INFINITY;
  for (const event of order.events ?? []) {
    if (event.kind === 'precheck_printed') printed = Math.max(printed, Date.parse(event.at));
  }
  if (printed === Number.NEGATIVE_INFINITY) return false;
  // TM-2303: a bill that says what it came to stays asked until paid; if the total moved, it is
  // "changed" (`staleBill`). One from an older tablet has no total: a dish added puts it back.
  if (lastBill(order)?.total != null) return true;
  return liveLines(order).every((line) => Date.parse(line.created_at) <= printed);
}

/**
 * TM-2303: the kitchen's side of an order still counts (a dish to serve, dishes unsent or held):
 * it is open, or its bill was asked and a dish came after it (even at the same total, as a swap
 * for one of the same price) or the total moved since.
 */
export function kitchenLive(order: Order, nowMs?: number): boolean {
  const stage = stageOf(order, nowMs);
  if (stage === 'open') return true;
  if (stage !== 'bill') return false;
  if (staleBill(order) !== null) return true;
  const last = lastBill(order);
  return last !== null && liveLines(order).some((line) => Date.parse(line.created_at) > last.at);
}

/** The latest bill shown or printed, and what it came to (null when the event did not say). */
function lastBill(order: Order): { at: number; total: Centavos | null } | null {
  let last: { at: number; total: Centavos | null } | null = null;
  for (const event of order.events ?? []) {
    if (event.kind !== 'precheck_printed') continue;
    const at = Date.parse(event.at);
    if (last !== null && at < last.at) continue;
    const total = (event.data as { total?: unknown } | null | undefined)?.total;
    last = {
      at,
      total: typeof total === 'number' && Number.isSafeInteger(total) ? (total as Centavos) : null,
    };
  }
  return last;
}

/**
 * TM-2303 (proposed, recommended default): the bill the guest holds no longer holds, because the
 * total changed after it was shown or printed (a dish, a void, a discount). Null while it holds,
 * once a new bill is shown, or when the bill did not say its total. Money display only.
 */
export function staleBill(order: Order): { shown: Centavos; now: Centavos } | null {
  if (order.status !== 'open') return null;
  const last = lastBill(order);
  if (last?.total == null || last.total === order.totals.total) return null;
  return { shown: last.total, now: order.totals.total };
}

/**
 * #1220: what a partly paid order still owes, by the rule Cobrar and the bill use: the sum of
 * each check's `creditShares` net (the credit of an over-paid check taken off the checks that
 * owe); an order with no checks owes its own `totals.due`. Null when nothing was paid yet, when
 * all is paid, or when the figure equals the total: the screen then shows the total alone.
 */
export const amountLeft = moneyAmountLeft;

/** What an amount on the floor, a sheet or the phone bar shows: the total and, partly paid, what is left. */
export function amountShown(order: Order): { total: Centavos; left: Centavos | null } {
  return { total: order.totals.total, left: amountLeft(order) };
}

/** The words for it: the total, or "Por cobrar $X" when part of it is paid. */
export function amountText(order: Order): string {
  const { total, left } = amountShown(order);
  return left === null ? formatCentavos(total) : S.pos.pay.due(formatCentavos(left));
}

/** `nowMs`: on the server's clock (`useNow`, TM-2153). */
export function stageOf(order: Order, nowMs: number = onServerClock(Date.now())): Stage {
  // #880: a guest is paying by QR; or everything is paid and only the close is left.
  // (`activeQrCheckouts` takes the tablet's clock and puts it on the server's itself.)
  const guests = activeQrCheckouts(order, toTabletClock(nowMs));
  // "Cobrando": the payment is in and the provider has not confirmed; else a guest is paying.
  if (guests.length > 0) return guests.every((g) => g.capturing) ? 'qrCapturing' : 'qr';
  if (isPaidInFull(order) && !isOverpaid(order)) return 'settled';
  if (order.totals.paid > 0) return 'paying';
  return billRequested(order) ? 'bill' : 'open';
}

/** "Mesa 4", "Para llevar", "Venta rápida": what the order is called on every screen. */
export function orderTitle(order: Pick<Order, 'channel' | 'table_label' | 'name'>): string {
  const text = S.pos.orderTitle;
  if (order.table_label != null) return text.table(order.table_label);
  const base = channelTitle(order.channel);
  // #1246: the name of an order with no table comes first, so a card tells it from the others.
  return order.name == null || order.name === '' ? base : `${order.name} · ${base}`;
}

/**
 * TM-1907: the short number staff call a guest with no table by: the order's folio without its
 * zeros, device prefix and dash kept ("C-0006" is "C-6"), so two tablets never give the same
 * number (a folio is unique: the prefix is unique in the location).
 * None for a table order.
 * TODO: #1909 print it on the receipt and the kitchen slip (`packages/tickets`), and show it on the
 * Mesas card.
 */
export function pickupNumber(order: Pick<Order, 'table_label' | 'folio'>): string | null {
  if (order.table_label != null) return null;
  const match = /^([A-Z0-9]+)-(\d+)$/.exec(order.folio);
  if (match === null) return null;
  // The dash stays: prefix "A1" at 6 and prefix "A" at 16 would both read "A16" without it.
  return `${match[1] ?? ''}-${String(Number(match[2]))}`;
}

/** "Pedido C-6": the number on its own; null for a table order. */
export function pickupTitle(order: Pick<Order, 'table_label' | 'folio'>): string | null {
  const number = pickupNumber(order);
  return number === null ? null : S.pos.orderTitle.pickup(number);
}

/** TM-1907: a Cocina or Barra ticket's heading: "Pedido C-6" or "Pedido C-6 · Luis"; a table stays "Mesa 4". */
export function kitchenTitle(
  order: Pick<Order, 'channel' | 'table_label' | 'name' | 'folio'>,
): string {
  const title = pickupTitle(order);
  if (title === null) return orderTitle(order);
  return order.name == null || order.name === '' ? title : `${title} · ${order.name}`;
}

function channelTitle(channel: Order['channel']): string {
  const text = S.pos.orderTitle;
  // TODO: #1697 a named bar tab reads "Cuenta abierta", not "Para llevar".
  if (channel === 'takeout') return text.takeout;
  if (channel === 'counter') return text.counter;
  if (channel === 'delivery') return text.delivery;
  return text.noTable;
}

/** Whole minutes since the order was opened, never negative (a device clock can be behind). */
export function minutesOpen(order: Pick<Order, 'opened_at'>, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - Date.parse(order.opened_at)) / 60_000));
}
