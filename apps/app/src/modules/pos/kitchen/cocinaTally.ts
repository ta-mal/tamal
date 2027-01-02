import type { KitchenLineView, KitchenTicketView } from '../../../local/kitchenDocs';

/**
 * TM-2306 (waiter loop r162, proposed, recommended default): the "Por hacer" strip on Cocina adds
 * each dish across the station's open tickets, so a cook batching 18 gringas reads one number
 * instead of eight cards. Only plates not yet Listo count; a dish's options and note never split
 * it (the notes stay on the tickets). Display only: nothing is stored. Pure, so the rules are
 * pinned by `cocinaTally.test.ts` without a screen.
 */

/** One dish and how many plates of it are still to make. */
export interface DishTotal {
  name: string;
  count: number;
}

const WHOLE = /^\d+$/;

/** A plate the cook still has to make: not struck, replaced or sold out, a whole count. */
function toMake(line: KitchenLineView): boolean {
  return !line.voided && !line.replaced && !line.soldOut && WHOLE.test(line.qty);
}

/**
 * The dishes to make across `tickets`, the most first (a tie keeps the dish seen first).
 * `doneOf` says whether a line is done as the screen shows it (a tap still saving counts).
 */
export function dishTally(
  tickets: readonly KitchenTicketView[],
  doneOf: (ticket: KitchenTicketView, line: KitchenLineView) => boolean,
): DishTotal[] {
  const totals = new Map<string, number>();
  for (const ticket of tickets) {
    for (const line of ticket.lines) {
      if (!toMake(line) || doneOf(ticket, line)) continue;
      totals.set(line.name, (totals.get(line.name) ?? 0) + line.plates);
    }
  }
  // `sort` is stable: dishes with the same count stay in the order they were first seen.
  return [...totals].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}
