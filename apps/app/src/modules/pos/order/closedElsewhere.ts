import type { Order } from '@tamal/api-client';
import { formatLineQty } from '@tamal/tickets';
import type { Floor } from '../../../local/queries';
import { formatCentavos, S } from '../../../strings';
import { closedDue } from '../closedDue';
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
/**
 * #1988 (waiter loop r96): the words of the D32 panel. `due`: "Falta cobrar $85.00: 1 Gringa de
 * pastor. No lo vuelvas a pedir ni a cobrar en otra cuenta." when the closed bill still owes (a
 * dish this or another tablet rang that the closing tablet never saw), else null. `note`: the design's "Lo que agregaste aquí se guardó y el
 * gerente lo revisa." when this tablet's dishes are among what is owed or came after the close;
 * "Se guardó en la cuenta y el gerente lo revisa." when what is owed is not this tablet's;
 * otherwise "Ya no se puede agregar nada a esta cuenta.".
 */
export function closedElsewhereText(
  order: Order,
  deviceId: string | undefined,
  weightItems?: ReadonlySet<string>,
): { due: string | null; note: string } {
  const owed = closedDue(order);
  const T = S.pos.orderScreen;
  const items =
    owed?.lines
      ?.map(
        (l) =>
          `${formatLineQty({ qty: l.qty, menu_item_id: l.menu_item_id }, weightItems)} ${l.name}`,
      )
      .join(', ') ?? null;
  const mine =
    addedHereAfterClose(order, deviceId) ||
    (deviceId !== undefined && (owed?.lines ?? []).some((l) => l.device_id === deviceId));
  return {
    due:
      owed === null
        ? null
        : `${T.closedElsewhereDue(formatCentavos(owed.due), items)} ${T.closedElsewhereNoAgain}`,
    note: mine
      ? T.closedElsewhereSaved
      : owed !== null
        ? T.closedElsewhereKept
        : T.closedElsewhereNothing,
  };
}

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
