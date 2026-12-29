import type { Order } from '@tamal/api-client';
import { useEffect, useRef } from 'react';
import type { Floor } from '../../../local/queries';
import { S } from '../../../strings';
import { clockOf } from './clock';
import { firstNameOf } from './senders';

/**
 * TM-2147 (waiter loop r128): a tablet that opened a free table watched nothing until its first
 * dish, so an order another tablet sent there meanwhile never showed: the waiter saw "El pedido
 * está vacío" and rang the same drinks again. While the screen has no order, it now takes the
 * table's open order as soon as the sync brings it (the floor read follows every pull), and says
 * who opened the table and when. What this tablet then rings goes onto that order; a guest count
 * or table note said before is saved onto it as for any order that appears (`useGuests`,
 * `useTableNote`: only where the order has none).
 *
 * Two tablets that both opened the table offline made two bills; that stays with the join rules
 * (#1259, #1271): the newer bill folds into the older one. This only covers the screen that has
 * no bill of its own yet.
 */

/**
 * The table's open order the screen would show: the oldest, the one a join keeps (`readFloor`
 * order); or, when the table was joined into another table's bill meanwhile (TM-1830), that bill,
 * as its tile now opens it.
 */
export function arrivingOrder(floor: Floor | null, tableId: string | null): Order | null {
  if (floor === null || tableId === null) return null;
  for (const area of floor.areas) {
    const found = area.tables.find((entry) => entry.table.id === tableId);
    if (found !== undefined) return found.orders[0] ?? found.joinedInto?.order ?? null;
  }
  return null;
}

/** "Ana ya abrió esta mesa a las 14:28" (first name only), or "Otra tablet …" with no known name. */
export function arrivedText(
  order: Pick<Order, 'opened_by' | 'opened_at'>,
  names: Readonly<Record<string, string>>,
  timeZone: string | null,
): string {
  const name = firstNameOf(names[order.opened_by] ?? '');
  return S.pos.floor.openedElsewhere(name === '' ? null : name, clockOf(order.opened_at, timeZone));
}

export interface ArrivingOrderArgs {
  floor: Floor | null;
  /** The screen's table; null for an order with no table (nothing to watch). */
  tableId: string | null;
  orderId: string | null;
  order: Order | null;
  /** A dish is being saved: its own write finds the table's order (`addDish`), so wait for it. */
  saving: boolean;
  deviceId: string | null;
  timeZone: string | null;
  adopt: (orderId: string) => void;
  say: (text: string) => void;
  /** The bill taken is another table's, which took this one in: "sigues en la cuenta que quedó". */
  sayJoined: () => void;
}

export function useArrivingOrder({
  floor,
  tableId,
  orderId,
  order,
  saving,
  deviceId,
  timeZone,
  adopt,
  say,
  sayJoined,
}: ArrivingOrderArgs): void {
  const arrived = orderId === null && !saving ? arrivingOrder(floor, tableId) : null;
  const arrivedId = arrived?.id ?? null;
  useEffect(() => {
    if (arrivedId !== null) adopt(arrivedId);
  }, [arrivedId, adopt]);

  // The order the screen took from having none: said once it is read, when another tablet made it
  // (this screen's own first dish makes one too, and says nothing). Also when the first dish's
  // write itself found the other tablet's order.
  const before = useRef(orderId);
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (before.current === null && orderId !== null) told.current = orderId;
    before.current = orderId;
  }, [orderId]);
  const names = floor?.names;
  useEffect(() => {
    if (order === null) return;
    if (told.current !== order.id) return;
    told.current = null;
    // A bill of another table took this one in: this screen could not have made that join (the
    // table was free on it), whoever made the bill, so it always says so.
    if (order.table_id !== tableId) {
      sayJoined();
      return;
    }
    if (deviceId === null || order.device_id === deviceId) return;
    say(arrivedText(order, names ?? {}, timeZone));
  }, [order, deviceId, tableId, names, timeZone, say, sayJoined]);
}
