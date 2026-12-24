/** What another screen asked Inventario to open: an ingredient, a recipe or a count. */
export interface Asked {
  tab: 'stock' | 'recipes' | 'counts';
  id: string;
  /** Its branch; null is the one Inventario opens on. */
  place: string | null;
}

/** Instead of a count's id: Conteos opens with a new one started (#210). */
export const NEW_COUNT = 'new';
/** Conteos opens on the last count, also with one half typed, which stays as it was (#210). */
export const LAST_COUNT = 'last';

let asked: Asked | null = null;

/** Said just before going to Inventario, which reads it once. */
export function askInventory(what: Asked | null): void {
  asked = what;
}
export const inventoryAsked = (): Asked | null => asked;
