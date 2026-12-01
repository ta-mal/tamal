import type { DecimalString, Order, OrderLine } from '@tamal/api-client';
import { UNSENT_REASON } from '@tamal/pos-documents';
import { isLive, isSent } from '../orders';

/**
 * The lines of an order as the ticket shows them.
 *
 * A line is never rewritten (contract 5.3, rule 2): changing how many, the options or the note
 * of a line that was not sent takes it back and puts another in its place, in one step. On the
 * document that is a voided line and a new one. The ticket shows one row that changed, in the
 * place it had: the functions here find, for each line not yet sent, the line it started as.
 */

/** A whole quantity as a number ("3" is 3), or null for one sold by weight ("0.750"). */
export function wholeQty(qty: DecimalString): number | null {
  if (!/^\d+$/.test(qty)) return null;
  const whole = Number(qty);
  return Number.isSafeInteger(whole) ? whole : null;
}

/** A whole number as the quantity of a line. */
export function qtyOf(whole: number): DecimalString {
  if (!Number.isSafeInteger(whole) || whole < 1) throw new RangeError(`not a quantity: ${whole}`);
  return String(whole) as DecimalString;
}

export interface TicketRow {
  /**
   * Stays the same while the row is changed (the id of the line it started as), so the row
   * keeps its place on the ticket and the keyboard keeps its focus on the button it pressed.
   */
  key: string;
  line: OrderLine;
}

interface Origin {
  id: string;
  at: number;
}

const stampOf = (at: string, by: string) => `${at}|${by}`;

/**
 * The lines the kitchen has not received, oldest row first. A row is as old as the line it
 * started as: adding one more taco to the first row of the ticket does not send it to the end.
 */
export function unsentRows(order: Order): TicketRow[] {
  const lines = order.lines ?? [];
  // A line that was replaced was voided at the very instant, and by the same person, that the
  // line in its place was created (`replaceLine` and a merging `addLine` use one stamp).
  const replaced = new Map<string, OrderLine[]>();
  for (const line of lines) {
    if (line.void == null || isSent(line)) continue;
    if (line.void.reason_code !== UNSENT_REASON.replaced) continue;
    const stamp = stampOf(line.void.at, line.void.by);
    const at = replaced.get(stamp);
    if (at) at.push(line);
    else replaced.set(stamp, [line]);
  }

  const origins = new Map<string, Origin>();
  const originOf = (line: OrderLine): Origin => {
    const known = origins.get(line.id);
    if (known) return known;
    const self: Origin = { id: line.id, at: Date.parse(line.created_at) };
    // Set before looking further back, so two lines that point at each other cannot loop.
    origins.set(line.id, self);
    // A line takes the place of a line of the same dish. Two rows changed in one millisecond
    // are told apart by that; and a line that replaced another always goes back to it, also
    // when the device's clock was set back in between.
    let origin: Origin | null = null;
    for (const before of replaced.get(stampOf(line.created_at, line.created_by)) ?? []) {
      if (before.id === line.id || before.menu_item_id !== line.menu_item_id) continue;
      const older = originOf(before);
      if (
        origin === null ||
        older.at < origin.at ||
        (older.at === origin.at && older.id < origin.id)
      ) {
        origin = older;
      }
    }
    origins.set(line.id, origin ?? self);
    return origin ?? self;
  };

  const used = new Set<string>();
  return lines
    .filter((line) => isLive(line) && !isSent(line))
    .map((line) => ({ line, origin: originOf(line) }))
    .sort(
      (a, b) =>
        a.origin.at - b.origin.at ||
        a.origin.id.localeCompare(b.origin.id) ||
        a.line.id.localeCompare(b.line.id),
    )
    .map(({ line, origin }) => {
      // Two rows from one origin (two changes in the same millisecond): the second is itself.
      const key = used.has(origin.id) ? line.id : origin.id;
      used.add(key);
      return { key, line };
    });
}

/**
 * What a station received, in the order it was added: the lines that were sent, with the ones
 * cancelled afterwards still there, struck through. A line taken back before it was sent was
 * never anybody's business and is not shown.
 */
export function sentLines(order: Order): OrderLine[] {
  return (order.lines ?? []).filter(isSent);
}

/**
 * How many of each dish are on the order and not sent yet, by dish id: the number on its
 * button in the menu. Something sold by weight counts as one.
 */
export function unsentByItem(order: Order): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of order.lines ?? []) {
    if (!isLive(line) || isSent(line)) continue;
    counts.set(line.menu_item_id, (counts.get(line.menu_item_id) ?? 0) + (wholeQty(line.qty) ?? 1));
  }
  return counts;
}

/** How many lines wait for each station, in the order given. A station with none is left out. */
export function unsentByStation(
  rows: readonly TicketRow[],
  stations: readonly { id: string; name: string }[],
): { name: string; count: number }[] {
  return stations
    .map((station) => ({
      name: station.name,
      count: rows.filter(({ line }) => line.station_id === station.id).length,
    }))
    .filter(({ count }) => count > 0);
}

/** How many things are on the order: whole quantities added up, anything by weight as one. */
export function pieces(lines: readonly OrderLine[]): number {
  return lines.reduce((sum, line) => sum + (wholeQty(line.qty) ?? 1), 0);
}

/** What `addLine` and `replaceLine` need to put the same dish on the order again. */
export function factsOf(line: OrderLine): {
  menuItemId: string;
  options: { optionId: string; qty: number }[];
  note: string | null;
  seat: number | null;
  checkId: string;
} {
  return {
    menuItemId: line.menu_item_id,
    options: (line.modifiers ?? []).map((modifier) => ({
      optionId: modifier.option_id,
      qty: modifier.qty ?? 1,
    })),
    note: line.note ?? null,
    seat: line.seat ?? null,
    checkId: line.check_id,
  };
}
