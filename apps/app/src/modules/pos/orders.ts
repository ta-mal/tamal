import type { Order, OrderLine } from '@tamal/api-client';
import { es } from '../../strings';

/**
 * What the POS screens read off an order, beyond what the document says outright. Pure
 * functions: no amounts are worked out here (those are the document's, `order.totals`).
 */

/** Where an open order is in its life, as the floor shows it. */
export type Stage = 'open' | 'bill' | 'paying';

export const isLive = (line: OrderLine): boolean => line.void == null;
export const isSent = (line: OrderLine): boolean => line.sent_at != null;

/** The lines on the order that the kitchen has not received: what "Enviar" would send. */
export function unsentLines(order: Order): OrderLine[] {
  return (order.lines ?? []).filter((line) => isLive(line) && !isSent(line));
}

/** The lines someone will pay for. */
export function liveLines(order: Order): OrderLine[] {
  return (order.lines ?? []).filter(isLive);
}

/**
 * The guests asked for the bill: a pre-check was printed and the order did not change since.
 * A dish added, taken off or cancelled afterwards puts the table back to "open", because that
 * bill is no longer the bill.
 */
export function billRequested(order: Order): boolean {
  let printed = Number.NEGATIVE_INFINITY;
  for (const event of order.events ?? []) {
    if (event.kind === 'precheck_printed') printed = Math.max(printed, Date.parse(event.at));
  }
  if (printed === Number.NEGATIVE_INFINITY) return false;
  return (order.lines ?? []).every(
    (line) =>
      Date.parse(line.created_at) <= printed &&
      (line.void == null || Date.parse(line.void.at) <= printed),
  );
}

export function stageOf(order: Order): Stage {
  if (order.totals.paid > 0) return 'paying';
  return billRequested(order) ? 'bill' : 'open';
}

/** "Mesa 4", "Para llevar", "Venta rápida": what the order is called on every screen. */
export function orderTitle(order: Pick<Order, 'channel' | 'table_label'>): string {
  if (order.table_label != null) return es.pos.orderTitle.table(order.table_label);
  if (order.channel === 'takeout') return es.pos.orderTitle.takeout;
  if (order.channel === 'counter') return es.pos.orderTitle.counter;
  if (order.channel === 'delivery') return es.pos.orderTitle.delivery;
  return es.pos.orderTitle.noTable;
}

/** Whole minutes since the order was opened, never negative (a device clock can be behind). */
export function minutesOpen(order: Pick<Order, 'opened_at'>, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - Date.parse(order.opened_at)) / 60_000));
}
