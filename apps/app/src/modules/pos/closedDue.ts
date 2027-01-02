import type { Centavos, Order, OrderLine } from '@tamal/api-client';
import { walkoutAmount } from '../../local/walkout';
import { isLive } from './orders';

/**
 * #1988 (proposed, recommended default, waiter loop r96): what a closed bill still owes. A
 * tablet that was offline rang a dish on a table another tablet then charged and closed; the
 * server keeps the dish on the closed bill (it never refuses a sale that already happened) and
 * flags the order `sync_conflict` (contract 5.3, "status closed with something still due").
 * The closed bill, Cuentas cerradas and the waiter's panel say "Falta cobrar" from this.
 *
 * `due` is the order's own `totals.due`, less a counted walkout's amount (#1994,
 * `walkout.walkoutAmount`): nothing else is worked out here. `lines` names the dishes
 * that make it up only when that can be told for sure: among the live dishes of other devices
 * than the one that closed the bill (it charged what it had rung), exactly one set whose own
 * `amounts.net` add up to the due, newest first. Two sets that could be it (an offline Gringa
 * and another waiter's Cerveza at its price, which the cashier charged), more than
 * `MAX_CANDIDATES` dishes, a payment reversed (the due is then a paid dish's) or no close that
 * names a device: null, and the screens say the amount alone. Null when nothing is due.
 */
export interface ClosedDue {
  due: Centavos;
  lines: OrderLine[] | null;
}

/** Beyond this many dishes to choose from, the search for the one set is not worth it. */
export const MAX_CANDIDATES = 16;

// TODO: #1991 the corte lists the closed bills that still owe ("Cuentas cerradas con saldo").
export function closedDue(order: Order): ClosedDue | null {
  if (order.status !== 'closed') return null;
  // #1994: what a guest left without paying, with a manager's say-so, is no longer owed; only
  // what came after the walkout (a dish another tablet added) is.
  const due = (order.totals.due - walkoutAmount(order)) as Centavos;
  if (due <= 0) return null;
  return { due, lines: onlySetMakingUp(order, due) };
}

const newerFirst = (a: OrderLine, b: OrderLine): number =>
  Date.parse(b.created_at) - Date.parse(a.created_at) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/** The device of the latest `closed` event (by its instant), or null when there is none. */
function closingDevice(order: Order): string | null {
  let latest: { at: number; device: string } | null = null;
  for (const e of order.events ?? []) {
    if (e.kind !== 'closed') continue;
    const at = Date.parse(e.at);
    if (latest === null || at > latest.at) latest = { at, device: e.device_id };
  }
  return latest?.device ?? null;
}

function onlySetMakingUp(order: Order, due: number): OrderLine[] | null {
  if ((order.payments ?? []).some((p) => p.reversal != null)) return null;
  const closer = closingDevice(order);
  if (closer === null) return null;
  const pool = (order.lines ?? []).filter(
    (l) => isLive(l) && l.device_id !== closer && l.amounts.net > 0,
  );
  if (pool.length > MAX_CANDIDATES) return null;
  const found: OrderLine[][] = [];
  const picked: OrderLine[] = [];
  // Every subset of the pool, stopping at the second one that adds up to the due.
  const walk = (at: number, left: number): void => {
    if (found.length > 1 || left < 0) return;
    if (left === 0) {
      found.push([...picked]);
      return;
    }
    const line = pool[at];
    if (line === undefined) return;
    picked.push(line);
    walk(at + 1, left - line.amounts.net);
    picked.pop();
    walk(at + 1, left);
  };
  walk(0, due);
  const [only] = found;
  return found.length === 1 && only !== undefined ? only.sort(newerFirst) : null;
}
