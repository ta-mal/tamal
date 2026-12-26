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

/**
 * The allergy in the contract's spelling, or null when it says nothing (no allergen, no "otra").
 * An allergen a newer device wrote that this app does not know is kept, after the known ones in
 * the order given: copying a line (one more, "Repetir") never drops it.
 */
export function allergyOf(given: LineAllergy | null | undefined): LineAllergy | null {
  if (given == null) return null;
  const chosen = new Set(given.allergens ?? []);
  const known = new Set<string>(ALLERGENS);
  const allergens = [
    ...ALLERGENS.filter((a) => chosen.has(a)),
    ...[...chosen].filter((a) => !known.has(a)),
  ];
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
