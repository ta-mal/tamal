import type { DecimalString, LineAllergy, Order, OrderLine } from '@tamal/api-client';
import { lineGross } from '@tamal/money';
import { changeOf, voidedQty } from '../../../local/orderDocs';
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
  /** Its quantity is kilos, not a count (`isWeightLine`). */
  weight: boolean;
}

/**
 * Whether a row has "one more" and "one less". A weight is changed from its sheet, and so is a
 * line a manager allowed under the dish's floor (#750): a new line would need a new PIN.
 */
export function steppable(row: TicketRow): boolean {
  return !row.weight && row.line.price_approval == null && row.line.discount == null;
}

/** The lines that count, as rows, in the order the first of each chain was added. */
export function ticketRows(order: Order, weightItems?: ReadonlySet<string>): TicketRow[] {
  const lines = order.lines ?? [];
  const byId = new Map(lines.map((line) => [line.id, line]));
  // #1831: a dish whose extras changed after it was sent keeps the row (and place) it had.
  const changedFrom = new Map<string, string>();
  for (const line of lines) {
    const now = line.void == null ? undefined : changeOf(order, line);
    if (now !== undefined) changedFrom.set(now.id, line.id);
  }
  const earlierOf = (line: OrderLine): string | null =>
    line.replaces_line_id ?? changedFrom.get(line.id) ?? null;
  const rootOf = (line: OrderLine): OrderLine => {
    let root = line;
    const seen = new Set<string>([line.id]);
    for (let earlier = earlierOf(root); earlier !== null; earlier = earlierOf(root)) {
      const before = byId.get(earlier);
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
    .map(({ line, root }) => ({ key: root.id, line, weight: isWeightLine(line, weightItems) }));
}

/**
 * Lines the kitchen received and a manager then voided: they stay on the ticket, crossed out,
 * oldest void first. A line taken off before it was sent is not one of them.
 */
export function voidedRows(order: Order): OrderLine[] {
  // #1831: a change of extras is no void here: the dish stays on the ticket with its new extras.
  return (order.lines ?? [])
    .filter((line) => line.void != null && line.sent_at != null && !changeOf(order, line))
    .sort(
      (a, b) =>
        Date.parse(a.void?.at ?? '') - Date.parse(b.void?.at ?? '') || a.id.localeCompare(b.id),
    )
    .map((line) => {
      // #1302: a void that took some of a line's units says how many, and what they cost.
      const taken = voidedQty(order, line) as DecimalString;
      if (taken === line.qty) return line;
      const part = { ...line, qty: taken };
      return { ...part, amounts: { ...line.amounts, gross: lineGross(part) } };
    });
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
  for (const { line, weight } of unsentRows(rows)) {
    const count = weight ? 1 : (wholeQty(line.qty) ?? 1);
    totals.set(line.menu_item_id, (totals.get(line.menu_item_id) ?? 0) + count);
  }
  return totals;
}

/** How many things are on the order: whole quantities added up, anything by weight as one. */
export function pieces(rows: readonly TicketRow[]): number {
  return rows.reduce((sum, { line, weight }) => sum + plateCount(line, weight), 0);
}

/**
 * #1712, #1726: a line's plates, the one rule behind the Enviar button, "listos" and the tile:
 * its whole quantity ("3 × Taco" is 3), one when it is by weight. Wire quantities are decimal
 * strings: a quantity with decimals ("0.500", even "3.000") is a weight and counts as one plate.
 */
function plateCount(line: OrderLine, weight: boolean): number {
  return weight ? 1 : (wholeQty(line.qty) ?? 1);
}

/**
 * The plates of a line where the menu is not at hand (the floor tile, "listos"): the line itself
 * says if it is by weight (`isWeightLine` without the menu's list, which only an old line that
 * says nothing needs).
 */
export function platesOf(line: OrderLine): number {
  return plateCount(line, isWeightLine(line));
}

/** The plates of these lines added up. */
export function platesIn(lines: readonly OrderLine[]): number {
  return lines.reduce((sum, line) => sum + platesOf(line), 0);
}

/**
 * A line whose quantity is kilos. The server writes "2.000" back as "2", so the text alone is
 * not enough: the line says so itself (`sold_by_weight`, kept when it was sold, #760). A line
 * that says nothing (an old one) asks the menu (`weightItems`: the ids of the dishes sold by
 * weight). A quantity with decimals is a weight whatever the menu says now.
 */
export const isWeightLine = (line: OrderLine, weightItems?: ReadonlySet<string>): boolean =>
  line.qty.includes('.') || (line.sold_by_weight ?? weightItems?.has(line.menu_item_id) === true);

/** Kilos as the ticket says them: "0.350" is "0.35 kg", "2.000" is "2 kg". */
export function kilosText(qty: DecimalString): string {
  const [whole = '0', part = ''] = qty.split('.');
  const decimals = part.replace(/0+$/, '');
  return `${whole}${decimals === '' ? '' : `.${decimals}`} kg`;
}

/**
 * Kilos the waiter typed ("0.35" or "0,35"), as the text the order takes; null when it is not
 * a weight from 1 g to 1000 kg to the gram. Read as text, never as a float.
 */
export function parseKilos(typed: string): string | null {
  const match = /^(\d{0,4})(?:[.,](\d{1,3}))?$/.exec(typed.trim());
  if (match === null) return null;
  const whole = match[1] ?? '';
  const part = match[2] ?? '';
  if (whole === '' && part === '') return null;
  const grams = BigInt((whole || '0') + part.padEnd(3, '0'));
  if (grams < 1n || grams > 1_000_000n) return null;
  return `${whole === '' ? '0' : whole}${part === '' ? '' : `.${part}`}`;
}

/**
 * What a line costs: the quantity (a count or kilos, as text) times the unit price with its
 * options, in centavos, rounded half up once, exactly as the order will compute it.
 */
export function estimateCentavos(parts: { unit: number; extras: number; qty: string }): number {
  const priced = {
    qty: parts.qty,
    price: parts.unit,
    tax_rate: '0',
    modifiers: [{ price_delta: parts.extras, qty: 1 }],
  } as unknown as OrderLine;
  return lineGross(priced);
}

/**
 * The seats to choose from: 1 up to the guests of the order, the highest seat already used or
 * the one this line has; with none of those, four.
 */
export function seatChoices(of: {
  guests: number | null;
  used: readonly number[];
  current: number | null;
}): number[] {
  const top = Math.max(of.guests ?? 0, of.current ?? 0, ...of.used);
  return Array.from({ length: top === 0 ? 4 : top }, (_, n) => n + 1);
}

/**
 * What `replaceDish` needs to put the same dish on the order again, with another quantity (a
 * count), or with its own weight (`qty` null). A dish at an open price keeps its price.
 */
export function inputOf(
  line: OrderLine,
  qty: number | null,
): {
  menuItemId: string;
  qty?: number;
  weightKg?: string;
  unitPrice: number;
  /** #1930: a dish not on the menu keeps the name and the station it was rung with. */
  name: string;
  stationId: string | null;
  options: { optionId: string; qty: number }[];
  note: string | null;
  allergy: LineAllergy | null;
  seat: number | null;
} {
  return {
    menuItemId: line.menu_item_id,
    ...(qty === null ? { weightKg: line.qty } : { qty }),
    unitPrice: line.price,
    name: line.name,
    stationId: line.station_id ?? null,
    options: (line.modifiers ?? []).map((modifier) => ({
      optionId: modifier.option_id,
      qty: modifier.qty ?? 1,
    })),
    note: line.note ?? null,
    // #1547: one more or one less of a dish marked "Alergia" keeps the mark.
    allergy: line.allergy ?? null,
    seat: line.seat ?? null,
  };
}
