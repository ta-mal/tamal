import { type Centavos, centavos, type Order } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import type { Floor, FloorArea, FloorTable } from '../../../local/queries';
import { formatCentavos, S } from '../../../strings';
import { amountLeft, kitchenLive, type Stage, stageOf, staleBill } from '../orders';
/**
 * What the floor screen works out from the floor on the device: the state of each table, the
 * numbers at the top and the order of the open orders. Pure functions over the documents;
 * sums of money go through `@tamal/money`.
 */

export type TableStage = 'free' | Stage;

/** A table shows the furthest stage of its orders: one that is paying wins over one that is open. */
const URGENCY: readonly Stage[] = ['open', 'bill', 'paying', 'qrCapturing', 'qr'];

export function tableStage(orders: readonly Order[], nowMs?: number): TableStage {
  const stages = orders.map((order) => stageOf(order, nowMs));
  // "Pagada · por cerrar" (#880) says the whole table is paid: not while another order of it
  // still owes, so it counts only when every order is settled.
  if (stages.length > 0 && stages.every((s) => s === 'settled')) return 'settled';
  let stage: TableStage = 'free';
  for (const next of stages) {
    if (next === 'settled') continue;
    if (stage === 'free' || URGENCY.indexOf(next) > URGENCY.indexOf(stage)) stage = next;
  }
  return stage;
}

/** TM-2303: the table reads "Cuenta pedida" and the bill it showed no longer holds ("cambió"). */
export function tableBillChanged(orders: readonly Order[], nowMs?: number): boolean {
  return (
    tableStage(orders, nowMs) === 'bill' &&
    orders.some((order) => stageOf(order, nowMs) === 'bill' && staleBill(order) !== null)
  );
}

/** TM-2303: a table whose kitchen side still counts: open, or "Cuenta pedida" with dishes after it. */
export function tableKitchenLive(orders: readonly Order[], nowMs?: number): boolean {
  const stage = tableStage(orders, nowMs);
  return stage === 'open' || (stage === 'bill' && orders.some((o) => kitchenLive(o, nowMs)));
}

/** What the orders add up to. One order: its own total, untouched. */
export function totalOf(orders: readonly Order[]): Centavos {
  // #993: orders that each fit the cap may together pass it; stop at the cap like the server.
  return cappedSum(orders.map((order) => order.totals.total));
}

/**
 * #1220: what a table's tile says it comes to: the total, or "Por cobrar $X" when an order of it
 * is partly paid (the other orders count at their total).
 */
export function tableAmountText(orders: readonly Order[]): string {
  // An order paid in full that nobody has closed yet owes nothing: its due is 0, not its total.
  const owed = (order: Order): Centavos =>
    amountLeft(order) ??
    (order.totals.paid > 0 ? centavos(Math.max(0, order.totals.due)) : order.totals.total);
  const left = cappedSum(orders.map(owed));
  const partly = orders.some((order) => order.totals.paid > 0) && left > 0;
  return partly ? S.pos.pay.due(formatCentavos(left)) : formatCentavos(totalOf(orders));
}

/** The order that has been open the longest: its clock is the table's. */
export function oldestOf(orders: readonly Order[]): Order | undefined {
  return orders.reduce<Order | undefined>(
    (oldest, order) =>
      oldest === undefined || Date.parse(order.opened_at) < Date.parse(oldest.opened_at)
        ? order
        : oldest,
    undefined,
  );
}

/** Every open order of the floor, seated or not. */
export function openOrdersOf(floor: Floor): Order[] {
  return [
    ...floor.areas.flatMap(({ tables }) => tables.flatMap(({ orders }) => orders)),
    ...floor.elsewhere,
  ];
}

/** The orders waiting to pay first (somebody is waiting for change), then the oldest. */
export function byAttention(orders: readonly Order[]): Order[] {
  const rank = (order: Order) => (stageOf(order) === 'open' ? 1 : 0);
  return [...orders].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      Date.parse(a.opened_at) - Date.parse(b.opened_at) ||
      a.id.localeCompare(b.id),
  );
}

export interface FloorSummary {
  tables: number;
  occupied: number;
  orders: number;
  /** What all the open orders still owe. */
  due: Centavos;
  /** Orders whose bill was asked for. */
  bills: number;
}

/**
 * The numbers at the top. With a `staffId` ("Mis mesas", #1535) they are that person's only: the
 * tables they hold (`tables` and `occupied` both count those) and the open orders assigned to
 * them, counter orders included.
 */
export function summarize(floor: Floor, staffId?: string | null): FloorSummary {
  const all = floor.areas.flatMap((area) => area.tables);
  const own = staffId !== undefined && staffId !== null;
  const tables = own
    ? all.filter((table) => table.orders.some((order) => order.assigned_to === staffId))
    : all;
  const orders = own
    ? openOrdersOf(floor).filter((order) => order.assigned_to === staffId)
    : openOrdersOf(floor);
  return {
    tables: tables.length,
    occupied: tables.filter((table) => table.orders.length > 0 || table.joinedInto !== undefined)
      .length,
    orders: orders.length,
    // An order paid twice owes nothing; it must not take away what the others owe (#908).
    due: cappedSum(orders.map((order) => (order.totals.due > 0 ? order.totals.due : centavos(0)))),
    bills: orders.filter((order) => stageOf(order) === 'bill').length,
  };
}

/**
 * TM-1890: every table with an open order, the one open the longest first (a table's clock is its
 * oldest order's). Equal times keep a fixed order, the label ("2" before "10") and then the id, so
 * the list never shuffles between two draws.
 */
export function openTablesOldestFirst(areas: readonly FloorArea[]): FloorTable[] {
  const since = (each: FloorTable): number => Date.parse(oldestOf(each.orders)?.opened_at ?? '');
  return areas
    .flatMap(({ tables }) => tables)
    .filter((each) => each.orders.length > 0)
    .sort(
      (a, b) =>
        since(a) - since(b) ||
        a.table.label.localeCompare(b.table.label, 'es', { numeric: true }) ||
        a.table.id.localeCompare(b.table.id),
    );
}

/** The areas the chosen area leaves (null or an unknown id: all of them, untouched). */
export function filterAreas(floor: Floor, areaId: string | null): FloorArea[] {
  if (areaId === null) return floor.areas;
  const chosen = floor.areas.filter(({ area }) => area.id === areaId);
  // An area archived while it was chosen: back to every area.
  return chosen.length === 0 ? floor.areas : chosen;
}
