import type { Centavos, Order, OwingOrder } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import { handedOutAtMs } from './handedOut';
import { standingWalkout } from './walkout';

/**
 * #2168 (proposed, recommended default; #1991): the closed bills of a corte that still owe
 * ("Cuentas cerradas con saldo"), the server's `tamal_pos_core.owing_orders` on the shared
 * vectors (`shift_report.json`). A dish another tablet rang after the bill was charged and
 * closed, or a take-out handed out with "Entregar sin cobrar": its sale counts as sold and only
 * what was paid is in the money, so the corte lists it for the manager. Read as the order is now.
 */

const LIST_MAX = 50;
const ms = (iso: string | null | undefined): number =>
  iso == null ? 0 : Math.floor(Date.parse(iso));

/**
 * Every bill of `closed` (the shift's closed tickets) that still owes, by `closed_at` then id.
 * #1994: a bill with a standing walkout is listed under "Se fueron sin pagar" only.
 */
export function owingOrdersOf(closed: readonly Order[]): OwingOrder[] {
  return closed
    .filter((o) => o.status === 'closed' && o.totals.due > 0 && standingWalkout(o) === null)
    .map((o) => ({
      order_id: o.id,
      folio: o.folio,
      channel: o.channel,
      table_label: o.table_label ?? null,
      name: o.name ?? null,
      closed_at: o.closed_at ?? null,
      total: o.totals.total,
      paid: o.totals.paid,
      due: o.totals.due,
      handed_out: handedOutAtMs(o) !== null,
    }))
    .sort(
      (a, b) =>
        ms(a.closed_at) - ms(b.closed_at) ||
        (a.order_id < b.order_id ? -1 : a.order_id > b.order_id ? 1 : 0),
    );
}

/** At most 50 rows: the biggest `due` (the earlier of equal ones), still in their own order. */
export function keptOwingOrders(rows: readonly OwingOrder[]): OwingOrder[] {
  if (rows.length <= LIST_MAX) return [...rows];
  const ranked = rows.map((r, i) => ({ i, due: r.due })).sort((a, b) => b.due - a.due || a.i - b.i);
  const keep = new Set(ranked.slice(0, LIST_MAX).map((r) => r.i));
  return rows.filter((_, i) => keep.has(i));
}

/** What every closed bill still owes, at most the money cap. */
export function owingOrdersDue(rows: readonly OwingOrder[]): Centavos {
  return cappedSum(rows.map((r) => r.due));
}
