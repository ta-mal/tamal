/** What another screen asked Inventario to open: an ingredient, a recipe or a count. */
export interface Asked {
  tab: 'stock' | 'recipes' | 'counts';
  id: string;
  /** Its branch; null is the one Inventario opens on. */
  place: string | null;
}

let asked: Asked | null = null;

/** Said just before going to Inventario, which reads it once. */
export function askInventory(what: Asked | null): void {
  asked = what;
}
export const inventoryAsked = (): Asked | null => asked;
