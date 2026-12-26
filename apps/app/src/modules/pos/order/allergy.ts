import type { Allergen, LineAllergy, MenuItem, Order } from '@tamal/api-client';
import { allergyOf, sameAllergy } from '../../../local/allergyDocs';
import { S } from '../../../strings';
import { allergensOf } from './dishInfo';

/**
 * #1547 (proposed, recommended default): a dish marked "Alergia" (`OrderLine.allergy`, set once
 * with the line like its note) and the kitchen's "Revisado" (an `allergy_checked` event naming
 * the lines, the earliest standing). Pure functions; nothing here reads a clock.
 */

/** The chips the note sheet offers: the dish's own allergens this app knows, in the list's order. */
export const allergyChoices = (item: MenuItem): Allergen[] => allergensOf(item);

export { sameAllergy };

const normal = (allergens: readonly Allergen[], other: boolean): LineAllergy | null =>
  allergyOf({ allergens: [...allergens], other });

/** Adds or takes off one allergen; with nothing left the line has no allergy. */
export function toggleAllergen(
  allergy: LineAllergy | null,
  allergen: Allergen,
): LineAllergy | null {
  const given = allergy?.allergens ?? [];
  const next = given.includes(allergen)
    ? given.filter((a) => a !== allergen)
    : [...given, allergen];
  return normal(next, allergy?.other === true);
}

/** "Otra": an allergy the list does not have, written in the note. */
export function toggleOther(allergy: LineAllergy | null): LineAllergy | null {
  return normal(allergy?.allergens ?? [], allergy?.other !== true);
}

/** An allergen's Spanish name; a code a newer device wrote that this app does not know, as is. */
function allergenName(allergen: Allergen): string {
  const names: Partial<Record<string, string>> = S.pos.dishInfo.allergen;
  return names[allergen] ?? allergen;
}

/** What the order line and the Cocina screen say: "Cacahuate, Ajonjolí", "Otra (ver nota)". */
export function allergyText(allergy: LineAllergy): string {
  const names = (allergy.allergens ?? []).map((a) => allergenName(a));
  const other = allergy.other === true || names.length === 0;
  if (!other) return names.join(', ');
  return names.length === 0 ? S.pos.allergy.otherRead : S.pos.allergy.andOther(names.join(', '));
}

/**
 * Each line with an allergy that some `allergy_checked` event names, with the instant of the
 * earliest one. Events are added by id and never rewritten, so every device ends the same.
 */
// TODO: #1571 count only events whose person holds `pos.kitchen` (the server already flags others).
export function checkedAllergies(order: Pick<Order, 'lines' | 'events'>): Map<string, string> {
  const marked = new Set((order.lines ?? []).filter((l) => l.allergy != null).map((l) => l.id));
  const found = new Map<string, string>();
  for (const event of order.events ?? []) {
    if (event.kind !== 'allergy_checked') continue;
    const ids: unknown = event.data?.line_ids;
    if (!Array.isArray(ids)) continue;
    for (const id of ids as unknown[]) {
      if (typeof id !== 'string' || !marked.has(id)) continue;
      const earlier = found.get(id);
      if (earlier === undefined || Date.parse(event.at) < Date.parse(earlier))
        found.set(id, event.at);
    }
  }
  return found;
}
