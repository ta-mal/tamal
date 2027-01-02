import type { KitchenLineView } from '../../../local/kitchenDocs';

/**
 * #1924 (waiter loop r76, proposed, recommended default "comanda-grande"): the same dish on a
 * Cocina ticket is one row with its count ("2 Pastor"). Pure, so the rules are tested without a
 * screen (`cocinaGroups.test.ts`).
 *
 * #2004 (waiter loop r102, proposed, recommended default "cocina-agrupa"): the row holds the dish
 * across seats too ("9 × Gringa", seats 1 to 8 and 12 under it), and a row keeps together while
 * some of its plates are done: each line keeps its own state, so one seat can be marked alone
 * (`cocinaSeats.test.ts`). Only the view groups; nothing stored changes.
 */

/** The lines of one seat inside a row (`seat` null: the dishes for the table, no seat). */
export interface SeatPart {
  seat: number | null;
  lines: KitchenLineView[];
  plates: number;
}

/** One row of a ticket: the lines it stands for, the first one, and the count it shows. */
export interface DishRow {
  /** The row's first line: its name, options, note and marks are every line's. */
  line: KitchenLineView;
  /** Every line of the row, in ticket order (one tap acts on all of them). */
  lines: KitchenLineView[];
  /** "2", the quantities added; a weight ("0.35 kg") is never added. */
  qty: string;
  /** #2004: the row's seats in order (no seat first); empty when no line has a seat. */
  seats: SeatPart[];
}

/** A ticket of more than this many rows takes two columns of the wall. */
const BIG_ROWS = 4;

export function isBigTicket(rows: number): boolean {
  return rows > BIG_ROWS;
}

const WHOLE = /^\d+$/;

/**
 * Lines that read alike to the cook: same dish, options, note, allergy and marks (a change of
 * extras too). #2004: the seat and the done state are not part of it (the seats show under the
 * row, each line keeps its state).
 */
function sameKey(line: KitchenLineView, offMenu: boolean): string | null {
  if (!WHOLE.test(line.qty)) return null;
  return JSON.stringify([
    offMenu, // #1930: a typed "Pastor" never joins the menu's Pastor
    line.name,
    line.modifiers,
    line.note,
    line.allergy,
    line.voided,
    line.soldOut,
    line.replaced,
    // #1831: "CAMBIO: sin aguacate" is one dish's, never a row's
    line.change,
  ]);
}

/**
 * #2004: the lines a tap on a row (or on one of its seats) writes: the ones still to make, or,
 * when every one is done, all of them, to take them back. A done line is never written twice.
 */
export function tapLines(
  lines: readonly KitchenLineView[],
  doneOf: (line: KitchenLineView) => boolean,
): KitchenLineView[] {
  const pending = lines.filter((l) => !doneOf(l));
  return pending.length > 0 ? pending : [...lines];
}

/** #2004: the row's lines by seat, the dishes with no seat first; none when no line has a seat. */
function seatsOf(lines: readonly KitchenLineView[]): SeatPart[] {
  if (lines.every((l) => l.seat === null)) return [];
  const bySeat = new Map<number | null, SeatPart>();
  for (const line of lines) {
    const part = bySeat.get(line.seat);
    if (part === undefined) {
      bySeat.set(line.seat, { seat: line.seat, lines: [line], plates: line.plates });
    } else {
      part.lines.push(line);
      part.plates += line.plates;
    }
  }
  return [...bySeat.values()].sort((a, b) => (a.seat ?? 0) - (b.seat ?? 0));
}

/**
 * What a tap on a row does: `ready` when its lines, all still to make, are every dish left on the
 * ticket (it is the ticket's "Listo"); else `each`, one write per line. `left`: the ticket's
 * tappable lines not done as the screen shows them.
 */
export function rowAction(
  lines: readonly KitchenLineView[],
  left: readonly KitchenLineView[],
): 'ready' | 'each' {
  const all = lines.length > 1 && lines.every((l) => !l.done);
  return all && left.every((l) => lines.some((each) => each.id === l.id)) ? 'ready' : 'each';
}

/**
 * Runs one write per line of a row, in order, and stops at the first that fails (`run` resolves
 * false): a later plate that saves must not wipe the message of the one that did not.
 */
export async function eachLine(
  lines: readonly KitchenLineView[],
  run: (line: KitchenLineView) => Promise<boolean>,
): Promise<void> {
  for (const line of lines) {
    if (!(await run(line))) return;
  }
}

/** The ticket's rows, in order of each dish's first line, each with its seats. */
export function groupLines(
  lines: readonly KitchenLineView[],
  offMenuOf: (line: KitchenLineView) => boolean = () => false,
): DishRow[] {
  const groups: KitchenLineView[][] = [];
  const byKey = new Map<string, KitchenLineView[]>();
  for (const line of lines) {
    const key = sameKey(line, offMenuOf(line));
    const group = key === null ? undefined : byKey.get(key);
    if (group === undefined) {
      const fresh = [line];
      groups.push(fresh);
      if (key !== null) byKey.set(key, fresh);
    } else {
      group.push(line);
    }
  }
  return groups.flatMap(withSeats);
}

/** A row's count: the quantities of its lines added (only whole ones are ever grouped). */
function rowOf(lines: KitchenLineView[]): DishRow {
  const [line] = lines;
  if (line === undefined) throw new Error('A row has at least one line.');
  const qty =
    lines.length === 1 ? line.qty : String(lines.reduce((sum, l) => sum + Number(l.qty), 0));
  return { line, lines, qty, seats: seatsOf(lines) };
}

/**
 * #2004: a row of two seats or more stays one row, its seat buttons showing which plates are
 * done. A row with no seat buttons has nothing else to show it, so its done plates (as the list
 * says, `line.done`, never a tap still saving) make a row of their own, as in #1924.
 */
function withSeats(lines: KitchenLineView[]): DishRow[] {
  const whole = rowOf(lines);
  if (whole.seats.length > 1 || whole.line.voided || whole.line.replaced) return [whole];
  const done = lines.filter((l) => l.done);
  if (done.length === 0 || done.length === lines.length) return [whole];
  const pending = lines.filter((l) => !l.done);
  return lines[0]?.done === true ? [rowOf(done), rowOf(pending)] : [rowOf(pending), rowOf(done)];
}
