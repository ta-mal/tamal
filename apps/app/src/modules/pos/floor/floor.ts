import type { Centavos, Order } from '@tamal/api-client';
import { sumCentavos } from '@tamal/money';
import type { Floor, FloorArea } from '../../../local/index';
import { type Stage, stageOf } from '../orders';

/**
 * What the floor screen works out from `q.floor()`: the state of each table, the numbers at
 * the top and the list of open orders. Pure functions over the documents; sums of money go
 * through `@tamal/money`.
 */

export type TableStage = 'free' | Stage;

/** A table shows the furthest stage of its orders: one that is paying wins over one that is open. */
const URGENCY: readonly Stage[] = ['open', 'bill', 'paying'];

export function tableStage(orders: readonly Order[]): TableStage {
  let stage: TableStage = 'free';
  for (const order of orders) {
    const next = stageOf(order);
    if (stage === 'free' || URGENCY.indexOf(next) > URGENCY.indexOf(stage)) stage = next;
  }
  return stage;
}

/** What the orders add up to. One order: its own total, untouched. */
export function totalOf(orders: readonly Order[]): Centavos {
  return sumCentavos(orders.map((order) => order.totals.total));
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

/**
 * The open orders as the side list shows them: the ones waiting to pay first (somebody is
 * waiting for change), then the oldest.
 */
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

export function summarize(floor: Floor): FloorSummary {
  const tables = floor.areas.flatMap((area) => area.tables);
  const orders = openOrdersOf(floor);
  return {
    tables: tables.length,
    occupied: tables.filter((table) => table.orders.length > 0).length,
    orders: orders.length,
    due: sumCentavos(orders.map((order) => order.totals.due)),
    bills: orders.filter((order) => stageOf(order) === 'bill').length,
  };
}

export interface FloorFilter {
  /** An area's id, or null for every area. */
  areaId: string | null;
  /** A staff id: only the tables with an order of this person. Null: everybody's. */
  assignedTo: string | null;
}

const isOf = (assignedTo: string | null) => (order: Order) =>
  assignedTo === null || order.assigned_to === assignedTo;

/** The areas and tables the filter leaves. "Mine" hides the tables that are not mine, free ones too. */
export function filterAreas(floor: Floor, filter: FloorFilter): FloorArea[] {
  const mine = isOf(filter.assignedTo);
  return floor.areas
    .filter(({ area }) => filter.areaId === null || area.id === filter.areaId)
    .map((each) =>
      filter.assignedTo === null
        ? each
        : {
            area: each.area,
            tables: each.tables
              .map((table) => ({ table: table.table, orders: table.orders.filter(mine) }))
              .filter((table) => table.orders.length > 0),
          },
    );
}

export function filterOrders(orders: readonly Order[], filter: FloorFilter): Order[] {
  return orders.filter(isOf(filter.assignedTo));
}
