import type { Allergen, LineAllergy } from '@tamal/api-client';

/**
 * #1547 (proposed): a line's allergy as the contract keeps it (`LineAllergy`): the allergens once
 * each in the fixed list's order, and `other`. No strings and no clock: what the order documents
 * and the screens share.
 */

/** The contract's `Allergen` set, in its order. */
export const ALLERGENS: readonly Allergen[] = [
  'peanut',
  'tree_nuts',
  'milk',
  'egg',
  'gluten',
  'soy',
  'fish',
  'shellfish',
  'sesame',
  'mustard',
  'celery',
  'sulfites',
];

/** The allergy in the contract's spelling, or null when it says nothing (no allergen, no "otra"). */
export function allergyOf(given: LineAllergy | null | undefined): LineAllergy | null {
  if (given == null) return null;
  const chosen = new Set(given.allergens ?? []);
  const allergens = ALLERGENS.filter((a) => chosen.has(a));
  const other = given.other === true;
  return allergens.length === 0 && !other ? null : { allergens, other };
}

/** Two allergies that say the same (null and absent are none). */
export function sameAllergy(
  a: LineAllergy | null | undefined,
  b: LineAllergy | null | undefined,
): boolean {
  return JSON.stringify(allergyOf(a)) === JSON.stringify(allergyOf(b));
}
