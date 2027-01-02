import type {
  Centavos,
  DecimalString,
  OffMenuItem,
  Order,
  Payment,
  RemakeItem,
  ReversedPayment,
  VoidItem,
} from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import { remadeLine } from './corteRemakes';
import { countedVoids } from './corteVoids';
import { changeOf, voidedGross, voidedQty } from './orderDocs';

/**
 * #1686 (proposed, recommended default "corte-con-detalle"): the corte's own cases, one row each,
 * as the server lists them (`tamal_pos_core.corte_detail`): each void, remake and reversed payment
 * with the dish or payment, the amount, the reason, who did it, who allowed it and when. Each list
 * holds exactly what its count counts. Pure functions of the documents; the shared corte vectors
 * keep the two equal.
 */

/** By instant to the millisecond, then `id` as text (the server's `instant_ms`, then `str`). */
function byInstant<T extends { at: string }>(id: (row: T) => string) {
  return (a: T, b: T) =>
    Date.parse(a.at) - Date.parse(b.at) || (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0);
}

/** Each void the corte counts among `orders` (`kitchenVoids` with the same `known`). */
export function voidItems(orders: readonly Order[], known: readonly Order[] = []): VoidItem[] {
  const rows: VoidItem[] = [];
  for (const [order, line] of countedVoids(orders, known)) {
    const gone = line.void;
    if (gone == null) continue;
    rows.push({
      order_id: order.id,
      folio: order.folio,
      line_id: line.id,
      name: line.name,
      // #1831: a change of extras that lowered the price takes no unit: the dish stays, whole.
      qty: (changeOf(order, line) ? line.qty : voidedQty(order, line)) as DecimalString,
      amount: voidedGross(order, line),
      reason_code: gone.reason_code,
      note: gone.note ?? null,
      was_prepared: gone.was_prepared,
      by: gone.by,
      authorized_by: gone.authorized_by ?? null,
      at: gone.at,
      // #2049: a quick void with no PIN, as the server lists it (`corte_detail.void_items`): not
      // on a bill the server holds for a missing permission (the device's mark alone says nothing).
      // TODO: #2094 list the server's own verdict (a pos.void holder is never held).
      quick:
        gone.quick === true &&
        (gone.authorized_by ?? null) === null &&
        !(order.flags ?? []).includes('permission_missing'),
    });
  }
  return rows.sort(byInstant((r) => r.line_id));
}

/** Each remake `remakeTotals` counts among `orders`, replacing a ticket (#1673) or not. */
export function remakeItems(orders: readonly Order[]): RemakeItem[] {
  const rows: RemakeItem[] = [];
  for (const order of orders) {
    for (const event of order.events ?? []) {
      const line = remadeLine(order, event);
      if (line === undefined || line.void != null || line.sent_at == null) continue;
      rows.push({
        order_id: order.id,
        folio: order.folio,
        event_id: event.id,
        line_id: line.id,
        name: line.name,
        qty: line.qty,
        reason_code: event.reason_code ?? null,
        note: event.note ?? null,
        waste_cost: event.waste_cost ?? null,
        by: event.by,
        authorized_by: event.authorized_by ?? null,
        at: event.at,
      });
    }
  }
  return rows.sort(byInstant((r) => r.event_id));
}

/** Adds decimal strings as the server's `Decimal` does: the result keeps the most decimals. */
function addQty(quantities: readonly string[]): string {
  const places = Math.max(0, ...quantities.map((q) => (q.split('.')[1] ?? '').length));
  let sum = 0n;
  for (const q of quantities) {
    const [whole = '0', frac = ''] = q.split('.');
    sum += BigInt(whole + frac.padEnd(places, '0'));
  }
  const digits = sum.toString().padStart(places + 1, '0');
  return places === 0 ? digits : `${digits.slice(0, -places)}.${digits.slice(-places)}`;
}

/**
 * #1930 (proposed, "platillo-libre"): the dishes not on the menu (`offMenu`: the catalog's
 * off-menu item ids) that `orders` (the shift's closed sales) sold, as the server lists them
 * (`off_menu_items`): live lines only, one row per name and unit price with the units summed and
 * the net amount, the biggest amount first, then the name, then the price. The caller keeps 50.
 */
export function offMenuItems(
  orders: readonly Order[],
  offMenu: ReadonlySet<string>,
): OffMenuItem[] {
  if (offMenu.size === 0) return [];
  const groups = new Map<
    string,
    { name: string; price: Centavos; qty: string[]; net: Centavos[] }
  >();
  for (const order of orders) {
    for (const line of order.lines ?? []) {
      if (!offMenu.has(line.menu_item_id) || line.void != null) continue;
      if (line.superseded_by != null) continue;
      const key = JSON.stringify([line.name, line.price]);
      const row = groups.get(key) ?? { name: line.name, price: line.price, qty: [], net: [] };
      row.qty.push(line.qty);
      row.net.push(line.amounts.net);
      groups.set(key, row);
    }
  }
  const rows: OffMenuItem[] = [...groups.values()].map((g) => ({
    name: g.name,
    price: g.price,
    qty: addQty(g.qty) as DecimalString,
    amount: cappedSum(g.net),
  }));
  return rows.sort(
    (a, b) =>
      b.amount - a.amount || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || a.price - b.price,
  );
}

/**
 * Each reversed one of `payments` (the drawer's) with its bill among `orders`; `tipPaidTo`: the
 * waiter a payout already paid each payment's tip (`paidThenReversed`).
 */
export function reversedPayments(
  payments: readonly Payment[],
  orders: readonly Order[],
  tipPaidTo: ReadonlyMap<string, string>,
): ReversedPayment[] {
  const bill = new Map<string, Order>();
  for (const o of orders) for (const p of o.payments ?? []) bill.set(p.id, o);
  const rows: ReversedPayment[] = [];
  for (const pay of payments) {
    const gone = pay.reversal;
    const order = bill.get(pay.id);
    if (gone == null || order === undefined) continue;
    rows.push({
      order_id: order.id,
      folio: order.folio,
      payment_id: pay.id,
      method: pay.method,
      amount: pay.amount,
      tip: pay.tip ?? (0 as Centavos),
      reason_code: gone.reason_code,
      note: gone.note ?? null,
      charged_by: pay.created_by,
      by: gone.by,
      authorized_by: gone.authorized_by ?? null,
      tip_paid_to: tipPaidTo.get(pay.id) ?? null,
      at: gone.at,
    });
  }
  return rows.sort(byInstant((r) => r.payment_id));
}

/** Everyone the listed rows name, so the corte names them (`staff_names`). */
export function peopleOf(
  voids: readonly VoidItem[],
  remakes: readonly RemakeItem[],
  reversals: readonly ReversedPayment[],
): string[] {
  const found: (string | null | undefined)[] = [];
  for (const v of voids) found.push(v.by, v.authorized_by);
  for (const m of remakes) found.push(m.by, m.authorized_by);
  for (const r of reversals) found.push(r.by, r.charged_by, r.authorized_by, r.tip_paid_to);
  return found.filter((who): who is string => who != null);
}
