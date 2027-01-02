import type { Order } from '@tamal/api-client';
import type { Floor, FloorTable } from '../../../local/queries';
import { S } from '../../../strings';
import { counts } from '../order/lines';
import { candidates, otherBlockText } from '../order/mergeRules';
import { canFreeTable } from '../../../local/release';
import { seatable } from './tableMarkView';

// TODO: #2012: offer "Se fue sin pagar" on the table's tile menu too (#1994 has it on the bill).

/**
 * #1242: what the floor works out for a table's actions (design 08 sections 3 and 5.7): whose
 * table it is, and which of the five actions a given order allows, with the reason for each one
 * that does not. Pure functions over the documents.
 */

const A = S.pos.floor.actions;

export type ActionId = 'free' | 'bill' | 'split' | 'move' | 'merge' | 'guests' | 'waiter';

export interface ActionRow {
  id: ActionId;
  label: string;
  /** Why the row is greyed; null: it works. */
  reason: string | null;
}

/** "Beto Ramos" is "BR"; one name is its first two letters. */
export function initialsOf(name: string | null): string | null {
  if (name === null) return null;
  const words = name
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '');
  const [first, second] = words;
  if (first === undefined) return null;
  const letters =
    second === undefined ? Array.from(first).slice(0, 2) : [first[0] ?? '', second[0] ?? ''];
  return letters.join('').toLocaleUpperCase('es-MX');
}

/** Whether somebody holds the table: one of its open orders is assigned to them. */
export function heldBy(floorTable: FloorTable, staffId: string): boolean {
  // TM-1830: a table another table's bill took in is held by whoever holds that bill.
  return [
    ...floorTable.orders,
    ...(floorTable.joinedInto ? [floorTable.joinedInto.order] : []),
  ].some((order) => order.assigned_to === staffId);
}

/** TM-1830: nobody sits there: no open order of its own and no bill that took it in. */
export function isFree(floorTable: FloorTable): boolean {
  return floorTable.orders.length === 0 && floorTable.joinedInto === undefined;
}

/** The person's own tables, the one open the longest first (design 3: "Mis mesas"). */
export function mineFirst(tables: readonly FloorTable[], staffId: string): FloorTable[] {
  const since = (each: FloorTable): number =>
    Math.min(
      ...[...each.orders, ...(each.joinedInto ? [each.joinedInto.order] : [])]
        .filter((o) => o.assigned_to === staffId)
        .map((o) => Date.parse(o.opened_at)),
    );
  return tables
    .filter((each) => heldBy(each, staffId))
    .sort((a, b) => since(a) - since(b) || a.table.label.localeCompare(b.table.label, 'es'));
}

/**
 * Whether "Deshacer" may still put an order back: it is still where (or with whom) this tablet
 * left it, as far as this tablet has heard. Another tablet's newer change, or a close, wins.
 */
export function undoStillApplies(
  now: Order | undefined,
  left: { tableId: string } | { staffId: string },
): boolean {
  if (now === undefined) return false;
  return 'tableId' in left ? now.table_id === left.tableId : now.assigned_to === left.staffId;
}

/**
 * The tables of the floor free to seat other than the order's own: where a move can go (#1923:
 * never a held or out-of-service one).
 */
export function freeTables(floor: Floor, order: Order): FloorTable[] {
  return floor.areas
    .flatMap((area) => area.tables)
    .filter((each) => seatable(each) && each.table.id !== order.table_id);
}

/** The five actions of an order, each with the reason it is greyed (paid, split by dish...). */
export function actionRows(order: Order, floor: Floor, canSell: boolean): ActionRow[] {
  const T = S.pos.transferSheet;
  const dishes = (order.lines ?? []).filter(counts).length;
  const noSell = canSell ? null : A.noSell;
  const bill = dishes === 0 ? A.noLines : order.totals.due <= 0 ? A.paidAll : null;
  const split = noSell ?? (dishes === 0 ? A.noLines : null);
  const move = noSell ?? (freeTables(floor, order).length === 0 ? A.noFree : null);
  const others = candidates(order, floor);
  // #1996: a bill with a payment stays and the other bill joins into it, so the payment greys the
  // row only when no other open bill can come in (each has a payment or a whole-bill discount).
  const merge =
    noSell ??
    (order.split_mode === 'by_item' || order.split_mode === 'by_seat'
      ? T.mergeSplit
      : order.discount != null
        ? T.mergeDiscounted
        : others.length === 0
          ? A.noMerge
          : others.every((other) => otherBlockText(order, other) !== null)
            ? T.mergePaidAll
            : null);
  const waiter =
    noSell ??
    (floor.waiters.every((person) => person.id === order.assigned_to) ? A.noWaiters : null);
  // #1922 (proposed, "liberar-mesa"): an open table with no dish, nothing sent and no payment is
  // freed from here, first, so it never waits as "Abierta · $0.00".
  const free: ActionRow[] =
    canSell && canFreeTable(order)
      ? [{ id: 'free', label: S.pos.release.action, reason: null }]
      : [];
  return [
    ...free,
    { id: 'bill', label: A.bill, reason: bill },
    { id: 'split', label: A.split, reason: split },
    { id: 'move', label: A.move, reason: move },
    { id: 'merge', label: A.merge, reason: merge },
    // TM-2172: the count of people, for a table's order (an order with no table has none).
    ...(order.table_id == null ? [] : [{ id: 'guests' as const, label: A.guests, reason: noSell }]),
    { id: 'waiter', label: A.waiter, reason: waiter },
  ];
}
