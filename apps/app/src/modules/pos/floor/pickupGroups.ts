import type { Order, PaymentMethod } from '@tamal/api-client';
import { addOnOf } from '../../../local/handedOut';
import { formatCentavos, S } from '../../../strings';
import { closedDue } from '../closedDue';

/**
 * #1817 (approved by ERMO 2026-12-27, waiter loop r49, "para-llevar-en-mesas"): the cards of
 * Mesas' "Para llevar" row. A paid take-out and the "+ Agregar" bills that go out with it are one
 * card: one kitchen state, one "Entregar" for all of them.
 */
export interface PickupGroup {
  /** The bag's own bill: the name, the folio and "+ Agregar" are its. */
  lead: Order;
  /** The lead first, then its paid "+ Agregar" bills, oldest first. */
  orders: Order[];
}

/**
 * The waiting take-outs (`awaitingPickup`, oldest first) as cards: each "+ Agregar" bill under
 * the bill it names when that one waits too; else a card of its own (its bag was handed over on
 * another tablet first, say).
 */
export function pickupGroups(awaiting: readonly Order[]): PickupGroup[] {
  const ids = new Set(awaiting.map((order) => order.id));
  const extras = new Map<string, Order[]>();
  const leads: Order[] = [];
  for (const order of awaiting) {
    const parent = addOnOf(order);
    if (parent !== null && ids.has(parent)) {
      extras.set(parent, [...(extras.get(parent) ?? []), order]);
    } else {
      leads.push(order);
    }
  }
  return leads.map((lead) => ({ lead, orders: [lead, ...(extras.get(lead.id) ?? [])] }));
}

/** How the card's bills were paid, each method once in the order paid; reversed payments left out. */
export function paidMethods(orders: readonly Order[]): PaymentMethod[] {
  const payments = orders
    .flatMap((order) => order.payments ?? [])
    .filter((payment) => payment.reversal == null)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  return [...new Set(payments.map((payment) => payment.method))];
}

/**
 * The card's payment line: "Pagado · Transferencia · Efectivo", or "Cerrada sin cobro" for a bag
 * with no payment standing (#1854's close at $0.00, a staff meal to go).
 */
export function paidLine(orders: readonly Order[]): string {
  const methods = paidMethods(orders);
  if (methods.length === 0) return S.pos.floor.pickupNoCharge;
  return S.pos.floor.pickupPaid(
    methods.map((method) => S.pos.floor.pickupMethods[method]).join(' · '),
  );
}

/**
 * #1988 on a bag: "Falta cobrar $35.00" when a dish was added to a paid bill after it closed
 * (another register's late line), as on "Cuentas cerradas"; null when nothing is owed.
 */
export function owedLine(orders: readonly Order[]): string | null {
  const owed = owedOf(orders);
  return owed > 0 ? S.pos.floor.closedDue(formatCentavos(owed)) : null;
}

/** What the card's bills still owe together (centavos, each closed bill's own `totals.due`). */
function owedOf(orders: readonly Order[]): number {
  return orders.reduce((sum, order) => sum + (closedDue(order)?.due ?? 0), 0);
}

/**
 * #2168 (proposed, recommended default): what "Entregar" asks before a bag that still owes goes
 * out: the amount its card says ("Falta cobrar $120.00") and the first of its bills that owes,
 * which "Cobrar" opens. Null for a paid bag or one closed at $0.00: it is handed out at once.
 */
export interface HandOutAsk {
  due: number;
  payOn: Order;
}

export function handOutAsk(orders: readonly Order[]): HandOutAsk | null {
  const due = owedOf(orders);
  const payOn = orders.find((order) => closedDue(order) !== null);
  return due > 0 && payOn !== undefined ? { due, payOn } : null;
}

/** #2168: the asked bag as it is now, with what it owes now; null once it no longer owes or waits. */
export function liveAsk(
  groups: readonly PickupGroup[],
  leadId: string | null,
): { group: PickupGroup; ask: HandOutAsk } | null {
  const group = leadId === null ? undefined : groups.find((each) => each.lead.id === leadId);
  const ask = group === undefined ? null : handOutAsk(group.orders);
  return group === undefined || ask === null ? null : { group, ask };
}

/** What the card's bills add up to (centavos, each bill's own total). */
export function groupTotal(orders: readonly Order[]): number {
  return orders.reduce((sum, order) => sum + order.totals.total, 0);
}
