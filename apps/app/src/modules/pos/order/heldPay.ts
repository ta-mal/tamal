import type { Order, OrderLine } from '@tamal/api-client';
import { droppableSoldOut } from './soldOutDrop';

/** What Cobrar and Cuenta say about the dishes "En espera" (#2170). */
export interface HeldAtPay<R> {
  /** The held rows the question names (not sold out); empty when it does not ask about them. */
  rows: R[];
  /** Every one of them can come off ("Quitar y cobrar"); false: only "Enviar y cobrar". */
  droppable: boolean;
}

/**
 * #2170 (proposed, recommended default, waiter loop r134): the dishes "En espera" Cobrar and
 * Cuenta ask about, only when this payment can close the bill (at most one check still owes): a
 * part paid on a split closes nothing, so a main held for a guest still eating is neither sent
 * early nor taken off. "Quitar y cobrar" is offered when every one can come off, each tried after
 * the sold-out ones as the drop makes them (`droppableSoldOut`); one a payment will not let come
 * off was paid for, so only "Enviar y cobrar" is offered.
 */
export function heldAtPay<R extends { key: string; line: OrderLine }>(
  order: Order | null,
  unsent: readonly R[],
  held: ReadonlySet<string>,
  soldOut: ReadonlySet<string>,
  droppableSoldOutKeys: ReadonlySet<string>,
): HeldAtPay<R> {
  if (order === null || held.size === 0) return { rows: [], droppable: true };
  if (order.checks.filter((check) => check.totals.due > 0).length > 1) {
    return { rows: [], droppable: true };
  }
  const rows = unsent.filter((row) => held.has(row.key) && !soldOut.has(row.key));
  const tried = droppableSoldOut(order, [
    ...unsent.filter((row) => droppableSoldOutKeys.has(row.key)),
    ...rows,
  ]);
  return { rows, droppable: rows.every((row) => tried.has(row.key)) };
}
