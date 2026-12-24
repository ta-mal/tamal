/** What another screen asked Inventario to open: an ingredient, a recipe or a count. */
export interface Asked {
  tab: 'stock' | 'recipes' | 'counts';
  /** Null opens the section alone; `NEW_COUNT` starts a count. */
  id: string | null;
  /** Its branch; null is the one Inventario opens on. */
  place: string | null;
}

/** Instead of a count's id: Conteos opens with a new one started (#210). */
export const NEW_COUNT = 'new';

let asked: Asked | null = null;

/** Said just before going to Inventario, which reads it once. */
export function askInventory(what: Asked | null): void {
  asked = what;
}
export const inventoryAsked = (): Asked | null => asked;
