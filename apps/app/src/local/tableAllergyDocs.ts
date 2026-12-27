import type { Allergen, Order } from '@tamal/api-client';
import { allergyParts, tableAllergyOf } from '@tamal/tickets';
import { ALLERGENS } from './allergyDocs';
import { type Actor, eventOf, instantOf, saved } from './orderDocs';

/**
 * #1775 (proposed, recommended default, waiter loop r39): "Alergia en la mesa". A mark is a
 * `table_allergy` event (`data.allergens`, `note`: what "Otra" is), added by id like any fact:
 * nothing rewrites or takes one off, so every device ends with every mark. The reading of the
 * marks is `tableAllergyOf` (`@tamal/tickets`), the same as the server's.
 */

/** The longest typed allergy a mark keeps (a line's note is 80; a joined bill's marks may add). */
export const TABLE_ALLERGY_NOTE_MAX = 500;

export interface TableAllergyInput {
  allergens: readonly Allergen[];
  /** What "Otra" is, as typed ("Fresa, mango"); empty or null: none. */
  other: string | null;
}

/**
 * Adds one mark. Allergens once each in the list's order, the typed words trimmed. A mark that
 * would add nothing the table does not already have is not added (the order comes back as it
 * was), so a second tap on "Marcar" writes nothing twice. A mark naming nothing at all is refused
 * by the caller before it gets here (the sheet's button waits for a chip or a word).
 */
export function recordTableAllergy(order: Order, input: TableAllergyInput, actor: Actor): Order {
  const allergens = ALLERGENS.filter((a) => input.allergens.includes(a));
  const parts = allergyParts(input.other);
  const table = tableAllergyOf(order);
  const known = new Set((table?.others ?? []).map((p) => p.toLowerCase()));
  const newCodes = allergens.filter((a) => !(table?.allergens ?? []).includes(a));
  const newParts = parts.filter((p) => !known.has(p.toLowerCase()));
  if (table !== null && newCodes.length === 0 && newParts.length === 0) return order;
  const at = instantOf(actor.now);
  const note = parts.join(', ').slice(0, TABLE_ALLERGY_NOTE_MAX);
  return saved(order, at, {}, [
    { ...eventOf('table_allergy', actor, at, { allergens }), note: note === '' ? null : note },
  ]);
}

/**
 * #1775: joining a bill into another (a manual join or the tablet's own fold) carries the
 * table allergy of the bill that goes away onto the one that stays, as one new mark, unless the
 * one that stays already says all of it. Null: nothing to carry.
 */
export function carriedTableAllergy(
  source: Pick<Order, 'events'>,
  target: Pick<Order, 'events'>,
): { allergens: string[]; note: string | null } | null {
  const from = tableAllergyOf(source);
  if (from === null) return null;
  const into = tableAllergyOf(target);
  const known = new Set((into?.others ?? []).map((p) => p.toLowerCase()));
  const covered =
    into !== null &&
    from.allergens.every((a) => into.allergens.includes(a)) &&
    from.others.every((p) => known.has(p.toLowerCase()));
  if (covered) return null;
  const note = from.others.join(', ').slice(0, TABLE_ALLERGY_NOTE_MAX);
  return { allergens: from.allergens, note: note === '' ? null : note };
}
