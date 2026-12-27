import type { Centavos, Order, OrderLine } from '@tamal/api-client';
import { amountLeft as moneyAmountLeft } from '@tamal/money';
import { isPaidInFull } from '../../local/orderDocs';
import { activeQrCheckouts, isOverpaid } from '../../local/qrPay';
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

/**
 * #1712, #1726: a line's plates: its whole quantity ("3 × Taco" is 3), else 1 (a dish by weight,
 * or a quantity with decimals: 0.5 kg is one plate). Wire quantities are decimal strings, so
 * "3.000" is 3. The same count as the Enviar button's `pieces`.
 */
export function platesOf(line: OrderLine): number {
  const count = Number(line.qty);
  return line.sold_by_weight !== true && Number.isInteger(count) && count >= 1 ? count : 1;
}

/** The plates of these lines added up. */
export function platesIn(lines: readonly OrderLine[]): number {
  return lines.reduce((sum, line) => sum + platesOf(line), 0);
}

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
  return liveLines(order).every((line) => Date.parse(line.created_at) <= printed);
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

export function stageOf(order: Order, nowMs: number = Date.now()): Stage {
  // #880: a guest is paying by QR; or everything is paid and only the close is left.
  const guests = activeQrCheckouts(order, nowMs);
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
