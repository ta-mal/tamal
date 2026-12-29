import type { Centavos, Order, OrderLine } from '@tamal/api-client';
import { isLive } from './orders';

/**
 * #1988 (proposed, recommended default, waiter loop r96): what a closed bill still owes. A
 * tablet that was offline rang a dish on a table another tablet then charged and closed; the
 * server keeps the dish on the closed bill (it never refuses a sale that already happened) and
 * flags the order `sync_conflict` (contract 5.3, "status closed with something still due").
 * The closed bill, Cuentas cerradas and the waiter's panel say "Falta cobrar" from this.
 *
 * `due` is the order's own `totals.due`; nothing is worked out here. `lines` names the dishes
 * that make it up when that can be told for sure: the newest live dishes (by `created_at`: the
 * ones the closing tablet had not seen) whose own `amounts.net` add up to the due exactly.
 * Otherwise null, and the screens say the amount alone. Null when nothing is due.
 */
export interface ClosedDue {
  due: Centavos;
  lines: OrderLine[] | null;
}

// TODO: #1991 the corte lists the closed bills that still owe ("Cuentas cerradas con saldo").
export function closedDue(order: Order): ClosedDue | null {
  if (order.status !== 'closed' || order.totals.due <= 0) return null;
  return { due: order.totals.due, lines: newestMakingUp(order, order.totals.due) };
}

const newerFirst = (a: OrderLine, b: OrderLine): number =>
  Date.parse(b.created_at) - Date.parse(a.created_at) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

function newestMakingUp(order: Order, due: number): OrderLine[] | null {
  const taken: OrderLine[] = [];
  let sum = 0;
  for (const line of (order.lines ?? []).filter(isLive).sort(newerFirst)) {
    if (sum === due) break;
    const net = line.amounts.net;
    if (net === 0) continue;
    taken.push(line);
    sum += net;
    if (sum > due) return null;
  }
  return sum === due ? taken : null;
}
