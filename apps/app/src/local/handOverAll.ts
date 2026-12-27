import { hasPermission, type Order, type Permission } from '@tamal/api-client';

/**
 * #1718 (proposed, recommended default "pasar-todas", waiter loop r30): "Pasar todas sus mesas
 * a…" hands every open order a waiter holds to another in one tap. Each order gets the same
 * hand-over "Cambiar mesero" writes (`transferDocs.changeWaiter`: its own `waiter_changed` event
 * and `assigned_to` under its clock), so the server checks each one as #1602 does and a tip stays
 * with whoever held the table when it was paid. Its Python twin is `tamal_pos_core.hand_over_all`
 * (no server caller: the server checks each hand-over as any other); both read
 * `packages/pos-core/tests/vectors/hand_over_all.json`.
 */

/** The open orders the floor shows as `holder`'s (`assigned_to`), oldest first (then by id). */
export function heldOrders(orders: readonly Order[], holder: string): Order[] {
  return orders
    .filter((order) => order.status === 'open' && order.assigned_to === holder)
    .sort(
      (a, b) =>
        Date.parse(a.opened_at) - Date.parse(b.opened_at) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
}

/**
 * Whether "Pasar todas sus mesas a…" is offered to `me` for `holder`'s orders: a person who may
 * sell who is the holder herself or a manager (`pos.reopen`), both makers #1602's maker check
 * accepts. A screen rule, not a permission: the server checks each hand-over again.
 */
export function mayHandOverAll(
  permissions: readonly Permission[],
  me: string,
  holder: string,
): boolean {
  if (!hasPermission(permissions, 'pos.sell')) return false;
  return me === holder || hasPermission(permissions, 'pos.reopen');
}
