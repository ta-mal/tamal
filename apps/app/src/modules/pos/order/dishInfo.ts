import type { Allergen, MenuItem } from '@tamal/api-client';
import { S } from '../../../strings';

/**
 * #1544: what a dish has and its allergens, as the waiter reads them ("¿trae cacahuate?"). The
 * restaurant writes both in the menu editor (`MenuItem.description`, `MenuItem.allergens`); an
 * empty list means it has not said, never that the dish is free of them. Pure functions.
 */

/** The allergens in the contract's order, each with the words a search for it may type (folded:
 * no accents, lower case). The label people see is `S.pos.dishInfo.allergen`. */
export const ALLERGEN_WORDS: Readonly<Record<Allergen, readonly string[]>> = {
  peanut: ['cacahuate', 'cacahuates', 'cacahuete', 'mani'],
  tree_nuts: ['nuez', 'nueces', 'almendra', 'almendras', 'pistache', 'pistaches', 'avellana'],
  milk: ['leche', 'lacteo', 'lacteos', 'lactosa'],
  egg: ['huevo', 'huevos'],
  gluten: ['gluten', 'trigo'],
  soy: ['soya', 'soja'],
  fish: ['pescado', 'pescados'],
  shellfish: ['marisco', 'mariscos', 'camaron', 'camarones', 'crustaceo', 'crustaceos', 'molusco'],
  sesame: ['ajonjoli', 'sesamo'],
  mustard: ['mostaza'],
  celery: ['apio'],
  sulfites: ['sulfito', 'sulfitos'],
};

const ORDER = Object.keys(ALLERGEN_WORDS) as Allergen[];

/** Text without accents and in lower case: what a search compares. "Piña" is "pina". */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export const wordsOf = (text: string): string[] =>
  fold(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** The dish's allergens the app knows, once each, in the contract's order. An unknown value from
 * a newer server is left out here (its label would be a code; see `unknownAllergens`) but still
 * counts as "has data". */
export function allergensOf(item: MenuItem): Allergen[] {
  const given = new Set<string>(item.allergens ?? []);
  return ORDER.filter((a) => given.has(a));
}

/** How many of the dish's allergens this app does not know (a newer server's): the sheet shows
 * them as "Otro alérgeno", so a dish with only those never reads as an empty list. */
export function unknownAllergens(item: MenuItem): number {
  const known = new Set<string>(ORDER);
  return new Set((item.allergens ?? []).filter((a) => !known.has(a))).size;
}

/** The dish says which allergens it has. False: the restaurant has not said (not "none"). */
export function hasAllergenData(item: MenuItem): boolean {
  return (item.allergens ?? []).length > 0;
}

/** What a search reads besides the name: the description's words and the allergens' words. A
 * description word that names an allergen brings that allergen's other words, so "nuez" finds
 * "con nueces" and "camarones" finds "de camarón". */
export function infoWords(item: MenuItem): string[] {
  const said = wordsOf(item.description ?? '');
  const named = ORDER.filter((a) => ALLERGEN_WORDS[a].some((word) => said.includes(word)));
  const allergens = new Set<Allergen>([...allergensOf(item), ...named]);
  return [...said, ...ORDER.filter((a) => allergens.has(a)).flatMap((a) => ALLERGEN_WORDS[a])];
}

/** Something typed reads as an allergen ("cacahuate", "nuez", "gluten", "maris"): three letters
 * or more that begin an allergen's word, or a word that begins with one of five letters or more
 * ("mostazas"; not "manitas" for "mani"). */
export function isAllergenQuery(query: string): boolean {
  return wordsOf(query).some(
    (typed) =>
      typed.length >= 3 &&
      ORDER.some((a) =>
        ALLERGEN_WORDS[a].some(
          (word) => word.startsWith(typed) || (word.length >= 5 && typed.startsWith(word)),
        ),
      ),
  );
}

/** The empty search's two lines. An allergen never gets "check how it is written": no dish
 * mentioning it is not the same as no dish having it. */
export function emptySearchText(query: string): { title: string; body: string } {
  const typed = query.trim();
  return isAllergenQuery(typed)
    ? { title: S.pos.dishInfo.noneMention(typed), body: S.pos.dishInfo.noneMentionBody }
    : { title: S.pos.menu.noResultsTitle(typed), body: S.pos.menu.noResultsBody };
}
