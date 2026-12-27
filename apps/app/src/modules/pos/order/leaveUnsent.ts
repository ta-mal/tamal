import type { Order } from '@tamal/api-client';
import type { TicketRow } from './lines';

/**
 * #1718 (proposed, recommended default "pasar-todas", waiter loop r30): the unsent rows the leave
 * question ("Hay 1 platillo sin enviar", design 5.3) leaves out, and its "Enviar" keeps back:
 * dishes someone else added, on an order the person at the screen does not hold. A manager who
 * looks at a table she handed to Beto is never pushed to send Ana's draft; it stays unsent for
 * Beto, who holds the table and is asked about every unsent dish when he leaves it.
 */
export function othersDrafts(
  rows: readonly TicketRow[],
  order: Pick<Order, 'assigned_to'> | null,
  me: string | null,
): Set<string> {
  if (order === null || me === null || order.assigned_to === me) return new Set();
  return new Set(rows.filter((row) => row.line.created_by !== me).map((row) => row.key));
}

/**
 * #1725: how many plates the leave question asks about: her own unsent dishes (`mine`), plus the
 * combo parts a station still owes (`owed`, a ticket that timed out) unless another waiter's draft
 * is on the table (`others`): holds count only with two or more unsent dishes, so the question's
 * Enviar would send that draft with them.
 */
export function leaveAsks({
  mine,
  owed,
  others,
}: {
  mine: number;
  owed: number;
  others: number;
}): number {
  return mine + (others === 0 ? owed : 0);
}
