import type { Centavos, Order, Walkout } from '@tamal/api-client';
import { holderAtClose } from './waiterSales';
import { standingWalkout, walkoutAmount } from './walkout';

/**
 * #1994 (proposed, recommended default "fuga-gerente"): the corte's "Se fueron sin pagar" rows
 * (`ShiftReport.walkout_items`), the twin of `tamal_pos_core.corte_walkouts`: one per closed
 * bill of the shift's sales with a counted walkout, by instant then the event's id. The waiter
 * is who held the table when it closed, named for the manager's information only.
 */
export function walkoutItems(closed: readonly Order[]): Walkout[] {
  const rows: { row: Walkout; at: number }[] = [];
  for (const order of closed) {
    const event = standingWalkout(order);
    if (event === null) continue;
    rows.push({
      at: Date.parse(event.at),
      row: {
        order_id: order.id,
        folio: order.folio,
        event_id: event.id,
        table_label: order.table_label ?? null,
        waiter_id: holderAtClose(order) ?? order.assigned_to,
        authorized_by: event.authorized_by ?? null,
        at: event.at,
        amount: walkoutAmount(order),
        paid: Math.max(0, order.totals.total - order.totals.due) as Centavos,
        note: event.note ?? null,
      },
    });
  }
  return rows
    .sort((a, b) => a.at - b.at || (a.row.event_id < b.row.event_id ? -1 : 1))
    .map((r) => r.row);
}

/** At most this many rows in each list of a corte (`SHIFT_REPORT_LIST_MAX`). */
const LIST_MAX = 50;

/** The `LIST_MAX` biggest walkouts (the earlier of equal ones), still in their order. */
export function keptWalkouts(rows: readonly Walkout[]): Walkout[] {
  if (rows.length <= LIST_MAX) return [...rows];
  const ranked = rows
    .map((r, i) => ({ i, amount: r.amount }))
    .sort((a, b) => b.amount - a.amount || a.i - b.i);
  const keep = new Set(ranked.slice(0, LIST_MAX).map((r) => r.i));
  return rows.filter((_, i) => keep.has(i));
}
