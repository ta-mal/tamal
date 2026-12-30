import type { MenuCategory, MenuItem } from '@tamal/api-client';
import { fold } from '../pos/order/dishInfo';
import { orderedCategories } from './categories';

export interface MenuSection {
  id: string;
  /** Null: a category this account is not told about. */
  category: MenuCategory | null;
  dishes: MenuItem[];
}

const byPlace = (a: MenuItem, b: MenuItem) =>
  (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name, 'es');

/** The menu as a printed one: its categories in the tablet's order, each with its dishes. A
 * category with nothing to show is left out; a dish never is. */
export function menuSections(
  dishes: readonly MenuItem[],
  categories: readonly MenuCategory[],
): MenuSection[] {
  const known = new Set(categories.map((c) => c.id));
  const sections: MenuSection[] = orderedCategories(categories).map((category) => ({
    id: category.id,
    category,
    dishes: dishes.filter((d) => d.category_id === category.id).sort(byPlace),
  }));
  sections.push({
    id: 'other',
    category: null,
    dishes: dishes.filter((d) => !known.has(d.category_id)).sort(byPlace),
  });
  return sections.filter((s) => s.dishes.length > 0);
}

/** The dishes whose name has what was typed, whatever its accents and capitals. */
export function findDishes(dishes: readonly MenuItem[], typed: string): MenuItem[] {
  const wanted = fold(typed).trim();
  return dishes.filter((d) => fold(d.name).includes(wanted));
}
