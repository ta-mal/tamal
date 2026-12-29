import type { KitchenLineView } from '../../../local/kitchenDocs';

/**
 * #1924 (waiter loop r76, proposed, recommended default "comanda-grande"): the same dish on a
 * Cocina ticket is one row with its count ("2 Pastor"). Pure, so the rules are tested without a
 * screen (`cocinaGroups.test.ts`).
 */

/** One row of a ticket: the lines it stands for, the first one, and the count it shows. */
export interface DishRow {
  /** The row's first line: its name, options, note and marks are every line's. */
  line: KitchenLineView;
  /** Every line of the row, in ticket order (one tap acts on all of them). */
  lines: KitchenLineView[];
  /** "2", the quantities added; a weight ("0.35 kg") is never added. */
  qty: string;
}

/** A ticket of more than this many rows takes two columns of the wall. */
const BIG_ROWS = 4;

export function isBigTicket(rows: number): boolean {
  return rows > BIG_ROWS;
}

const WHOLE = /^\d+$/;

/** Lines that read alike to the cook: same dish, options, note, allergy, seat, marks and state. */
function sameKey(line: KitchenLineView, done: boolean, offMenu: boolean): string | null {
  if (!WHOLE.test(line.qty)) return null;
  return JSON.stringify([
    offMenu, // #1930: a typed "Pastor" never joins the menu's Pastor
    line.name,
    line.modifiers,
    line.note,
    line.allergy,
    line.seat,
    line.voided,
    line.soldOut,
    line.replaced,
    done,
  ]);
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

/** The ticket's rows, in order of each dish's first line. */
export function groupLines(
  lines: readonly KitchenLineView[],
  doneOf: (line: KitchenLineView) => boolean,
  offMenuOf: (line: KitchenLineView) => boolean = () => false,
): DishRow[] {
  const rows: DishRow[] = [];
  const byKey = new Map<string, DishRow>();
  for (const line of lines) {
    const key = sameKey(line, doneOf(line), offMenuOf(line));
    const row = key === null ? undefined : byKey.get(key);
    if (row === undefined) {
      const fresh: DishRow = { line, lines: [line], qty: line.qty };
      rows.push(fresh);
      if (key !== null) byKey.set(key, fresh);
    } else {
      row.lines.push(line);
      row.qty = String(Number(row.qty) + Number(line.qty));
    }
  }
  return rows;
}
