import type { Order } from '@tamal/api-client';
import type { Floor } from '../../../local/queries';
import type { OrderTarget } from '../useOrderActions';

/**
 * The empty check "Abrir otra cuenta en Mesa N" opens: on the table of the closed order, with the
 * table's name from the screen's own target or the floor. Null for an order with no table
 * (takeout, quick sale) or a table the tablet no longer knows.
 */
export function otherBillTarget(
  order: Order,
  floor: Floor | null,
  target: OrderTarget,
): OrderTarget | null {
  const tableId = order.table_id ?? null;
  if (tableId === null) return null;
  const known = floor?.areas.flatMap((a) => a.tables).find((t) => t.table.id === tableId);
  // The floor's name for the order's own table first: the screen's target can name the table the
  // order had before another device moved it.
  const label =
    known?.table.label ?? (target.tableId === tableId ? target.tableLabel : null) ?? null;
  if (label === null) return null;
  return { orderId: null, tableId, tableLabel: label };
}

/**
 * D32 (design 9, "Another device closed the order"): whether this device added a line to the
 * order after the close that another device made. Those lines were stored by the server on the
 * closed check and the manager decides them, so the panel may say "lo que agregaste aquí se
 * guardó". With none, the panel does not claim it. Times are read as instants.
 * TODO: #803 this trusts each tablet's clock, as `closedOnDevice` does.
 */
export function addedHereAfterClose(order: Order, deviceId: string | undefined): boolean {
  if (deviceId === undefined) return false;
  let closedAt: number | null = null;
  for (const e of order.events ?? []) {
    if (e.kind !== 'closed') continue;
    const at = Date.parse(e.at);
    if (closedAt === null || at > closedAt) closedAt = at;
  }
  if (closedAt === null) return false;
  const closed = closedAt;
  return (order.lines ?? []).some(
    (l) => l.device_id === deviceId && Date.parse(l.created_at) > closed,
  );
}
