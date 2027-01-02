import type { Centavos, OpenOrder, Order, Payment, Shift } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import { changedPayments } from './changeMethod';

/**
 * #1822 (proposed, recommended default "mesas-abiertas"): the tables still open at a corte's cut,
 * the server's `tamal_pos_core.open_orders` on the shared vectors (`shift_report.json`).
 *
 * The cut is the shift's close, or now while it is open. An order is open at the cut when it was
 * opened by then, is not merged into another, and its latest `closed`, `cancelled` or `reopened`
 * event by then (by instant to the millisecond, then id) is a reopen, or it has none and had not
 * ended by then; while the shift is open, when its `status` is open. So a closed shift's corte
 * reads the same after a table it left open closes in a later shift.
 */

const LIST_MAX = 50;
const STATES = new Set(['closed', 'cancelled', 'reopened']);
const ms = (iso: string): number => Math.floor(Date.parse(iso));

/** When the corte is read: the shift's close, else null (open: now). */
export function corteCut(shift: Shift): string | null {
  return shift.close?.at ?? null;
}

/** Whether `order` was open at the corte's `cut` (null: now). */
export function openAt(order: Order, cut: string | null): boolean {
  // TODO: #1828 judge a merge by its `merged_out` event's time against the cut.
  if (order.merged_into_order_id != null) return false;
  if (cut === null) return order.status === 'open';
  const limit = ms(cut);
  if (ms(order.opened_at) > limit) return false;
  let last: { at: number; id: string; kind: string } | null = null;
  for (const e of order.events ?? []) {
    if (!STATES.has(e.kind)) continue;
    const at = ms(e.at);
    if (at > limit) continue;
    if (last === null || at > last.at || (at === last.at && e.id > last.id)) {
      last = { at, id: e.id, kind: e.kind };
    }
  }
  if (last !== null) return last.kind === 'reopened';
  if (order.status === 'open') return true;
  const ended = order.status === 'closed' ? order.closed_at : order.cancelled_at;
  return ended == null || ms(ended) > limit;
}

/**
 * Every payment of `order` live at the cut: taken by then and not reversed by then. A "Cambiar
 * forma de pago"'s new payment (#1829) carries the replaced one's `created_at`, so it is taken when
 * the replaced one's reversal was: before that the replaced one is the live one.
 */
function paidBy(order: Order, cut: string | null): Centavos {
  const payments = order.payments ?? [];
  if (cut === null)
    return cappedSum(payments.filter((p) => p.reversal == null).map((p) => p.amount));
  const limit = ms(cut);
  const byId = new Map(payments.map((p) => [p.id, p]));
  const replaced = new Map(
    [...changedPayments(order)].map(([oldId, next]) => [next.id, byId.get(oldId)]),
  );
  const taken = (p: Payment): string => replaced.get(p.id)?.reversal?.at ?? p.created_at;
  return cappedSum(
    payments
      .filter((p) => ms(taken(p)) <= limit && (p.reversal == null || ms(p.reversal.at) > limit))
      .map((p) => p.amount),
  );
}

/** Every order of the shift's location open at its cut, by `opened_at` then id. */
export function openOrdersOf(shift: Shift, orders: readonly Order[]): OpenOrder[] {
  const cut = corteCut(shift);
  const rows: OpenOrder[] = [];
  for (const o of orders) {
    if (o.location_id !== shift.location_id || !openAt(o, cut)) continue;
    const paid = paidBy(o, cut);
    // TODO: #1828 the total of the lines live at the cut, so a reprint reads as the first print.
    rows.push({
      order_id: o.id,
      folio: o.folio,
      channel: o.channel,
      table_label: o.table_label ?? null,
      name: o.name ?? null,
      opened_at: o.opened_at,
      total: o.totals.total,
      paid,
      due: Math.max(0, o.totals.total - paid) as Centavos,
    });
  }
  return rows.sort(
    (a, b) =>
      ms(a.opened_at) - ms(b.opened_at) ||
      (a.order_id < b.order_id ? -1 : a.order_id > b.order_id ? 1 : 0),
  );
}

/** At most 50 rows: the biggest `due` (the earlier of equal ones), still in their own order. */
export function keptOpenOrders(rows: readonly OpenOrder[]): OpenOrder[] {
  if (rows.length <= LIST_MAX) return [...rows];
  const ranked = rows.map((r, i) => ({ i, due: r.due })).sort((a, b) => b.due - a.due || a.i - b.i);
  const keep = new Set(ranked.slice(0, LIST_MAX).map((r) => r.i));
  return rows.filter((_, i) => keep.has(i));
}

/**
 * The payments in the shift's money (`paymentsOf`, by order id: those `paid_not_in_sales` sums,
 * none in review) of the orders open at the cut.
 */
export function paidOnOpenOrders(
  shift: Shift,
  orders: readonly Order[],
  paymentsOf: ReadonlyMap<string, readonly Payment[]>,
): Centavos {
  const cut = corteCut(shift);
  return cappedSum(
    orders
      .filter((o) => openAt(o, cut))
      .flatMap((o) => (paymentsOf.get(o.id) ?? []).map((p) => p.amount)),
  );
}
