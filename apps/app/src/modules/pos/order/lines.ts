import type { DecimalString, Order, OrderLine } from '@tamal/api-client';
import { isSent } from '../orders';

/**
 * The lines of an order as the ticket shows them.
 *
 * A line is never rewritten: changing how many, the options or the note of a line that was
 * not sent adds a line with `replaces_line_id`, and the data layer marks the old one
 * `superseded_by`. The ticket shows one row for the whole chain, in the place its first line had.
 */

/** A line that counts: not voided and not replaced by another. */
export const counts = (line: OrderLine): boolean => line.void == null && line.superseded_by == null;

/** A whole quantity as a number ("3" is 3), or null for one sold by weight ("0.750"). */
export function wholeQty(qty: DecimalString): number | null {
  if (!/^\d+$/.test(qty)) return null;
  const whole = Number(qty);
  return Number.isSafeInteger(whole) ? whole : null;
}

export interface TicketRow {
  /**
   * The id of the first line of the chain: it stays the same while the row is changed, so the
   * row keeps its place and the keyboard keeps its focus on the button it pressed.
   */
  key: string;
  line: OrderLine;
}

/** The lines that count, as rows, in the order the first of each chain was added. */
export function ticketRows(order: Order): TicketRow[] {
  const lines = order.lines ?? [];
  const byId = new Map(lines.map((line) => [line.id, line]));
  const rootOf = (line: OrderLine): OrderLine => {
    let root = line;
    const seen = new Set<string>([line.id]);
    while (root.replaces_line_id != null) {
      const before = byId.get(root.replaces_line_id);
      // A chain that loops back on itself, or one whose start is gone, ends where it is.
      if (before === undefined || seen.has(before.id)) break;
      seen.add(before.id);
      root = before;
    }
    return root;
  };
  return lines
    .filter(counts)
    .map((line) => ({ line, root: rootOf(line) }))
    .sort(
      (a, b) =>
        Date.parse(a.root.created_at) - Date.parse(b.root.created_at) ||
        a.root.id.localeCompare(b.root.id) ||
        a.line.id.localeCompare(b.line.id),
    )
    .map(({ line, root }) => ({ key: root.id, line }));
}

/**
 * Lines the kitchen received and a manager then voided: they stay on the ticket, crossed out,
 * oldest void first. A line taken off before it was sent is not one of them.
 */
export function voidedRows(order: Order): OrderLine[] {
  return (order.lines ?? [])
    .filter((line) => line.void != null && line.sent_at != null)
    .sort(
      (a, b) =>
        Date.parse(a.void?.at ?? '') - Date.parse(b.void?.at ?? '') || a.id.localeCompare(b.id),
    );
}

/** The rows the kitchen has not received. */
export const unsentRows = (rows: readonly TicketRow[]): TicketRow[] =>
  rows.filter(({ line }) => !isSent(line));

/** The rows the kitchen has received. */
export const sentRows = (rows: readonly TicketRow[]): TicketRow[] =>
  rows.filter(({ line }) => isSent(line));

/**
 * How many of each dish are on the order and not sent yet, by dish id: the number on its
 * button in the menu. Something sold by weight counts as one.
 */
export function unsentByItem(rows: readonly TicketRow[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const { line } of unsentRows(rows)) {
    totals.set(line.menu_item_id, (totals.get(line.menu_item_id) ?? 0) + (wholeQty(line.qty) ?? 1));
  }
  return totals;
}

/** How many things are on the order: whole quantities added up, anything by weight as one. */
export function pieces(rows: readonly TicketRow[]): number {
  return rows.reduce((sum, { line }) => sum + (wholeQty(line.qty) ?? 1), 0);
}

/** What `replaceDish` needs to put the same dish on the order again, with another quantity. */
export function inputOf(
  line: OrderLine,
  qty: number,
): {
  menuItemId: string;
  qty: number;
  options: { optionId: string; qty: number }[];
  note: string | null;
  seat: number | null;
} {
  return {
    menuItemId: line.menu_item_id,
    qty,
    options: (line.modifiers ?? []).map((modifier) => ({
      optionId: modifier.option_id,
      qty: modifier.qty ?? 1,
    })),
    note: line.note ?? null,
    seat: line.seat ?? null,
  };
}
