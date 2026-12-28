import { hasPermission, type Order, type Permission } from '@tamal/api-client';
import { holderAtClose } from './waiterSales';

/**
 * #1806 (proposed, recommended default "propina-quien-cobra"), review round 1: what a hand-over's
 * words may say about the next tips. A tip is whoever holds the table when the guest pays, by the
 * hand-overs the server counts (#1602, `handOvers.countedHandOvers`). A hand-over counts only when
 * its giver, the floor's holder (`assigned_to`, the `from` that `changeWaiter` writes), holds the
 * table by the hand-overs counted so far, and its maker is that giver, the receiver or a manager
 * (`pos.reopen`, the server's `event_proofs.unbacked_hand_overs`). Else the server stores it
 * marked and the tips stay with who held the table, and the words say so. A screen rule: the
 * server decides again on every push.
 */

/** The floor's holder is the one the server counts (no hand-over it marked put it there). */
// TODO: #1620 a hand-over made on this tablet is marked only once the server answers: until it
// syncs, a third waiter's hand-over still reads as counted here (and a later one chains on it).
function holderConfirmed(order: Order): boolean {
  const holder = holderAtClose(order);
  return holder !== null && holder === order.assigned_to;
}

/** Whether `me` handing `order` to `to` moves its next tips to `to`. */
export function handOverCounts(
  order: Order,
  permissions: readonly Permission[],
  me: string | null,
  to: string,
): boolean {
  if (!holderConfirmed(order)) return false;
  return me === order.assigned_to || me === to || hasPermission(permissions, 'pos.reopen');
}

/**
 * The sheet's line before the tap: `counts` (whoever is tapped gets the next tips), `self` (a
 * third waiter: only taking it herself counts; for anyone else the holder or a manager hands it
 * over), `manager` (the floor's holder is not the one the server counts: nothing moves the tips
 * until the table goes back to that one; no screen vouches for a hand-over yet, #1620).
 */
export type TipRuleKind = 'counts' | 'self' | 'manager';

export function tipRuleKind(
  order: Order,
  permissions: readonly Permission[],
  me: string | null,
): TipRuleKind {
  if (!holderConfirmed(order)) return 'manager';
  return me === order.assigned_to || hasPermission(permissions, 'pos.reopen') ? 'counts' : 'self';
}
