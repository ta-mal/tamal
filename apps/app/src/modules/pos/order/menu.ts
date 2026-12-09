import type { MenuCategory, MenuItem } from '@tamal/api-client';

/**
 * The menu as the order screen browses it: by category, and by a search that forgives accents
 * and capitals ("limon" finds "Agua de limón"). Pure functions; the screen keeps the index
 * between keystrokes so typing costs one pass over short strings.
 */

/** Text without accents and in lower case: what a search compares. "Piña" is "pina". */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export interface SearchIndex {
  entries: readonly { item: MenuItem; words: readonly string[] }[];
}

const wordsOf = (text: string): string[] =>
  fold(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Built once per menu: each dish with the words of its name, its short name and its code. */
export function indexMenu(items: readonly MenuItem[]): SearchIndex {
  return {
    entries: items.map((item) => ({
      item,
      words: [...wordsOf(item.name), ...wordsOf(item.short_name ?? ''), ...wordsOf(item.sku ?? '')],
    })),
  };
}

/**
 * The dishes that match every word typed, in the menu's order, with the ones where a word of
 * the dish starts with what was typed first ("tac" puts "Taco al pastor" before "Costra de
 * taco"). A blank query matches nothing: the screen then shows a category.
 */
export function search(index: SearchIndex, query: string): MenuItem[] {
  const typed = wordsOf(query);
  if (typed.length === 0) return [];
  const starts: MenuItem[] = [];
  const contains: MenuItem[] = [];
  for (const { item, words } of index.entries) {
    let every = true;
    let prefix = true;
    for (const part of typed) {
      if (words.some((word) => word.startsWith(part))) continue;
      prefix = false;
      if (!words.some((word) => word.includes(part))) {
        every = false;
        break;
      }
    }
    if (every) (prefix ? starts : contains).push(item);
  }
  return [...starts, ...contains];
}

export interface CategoryItems {
  category: MenuCategory;
  items: MenuItem[];
}

/**
 * The categories that have something to sell, in the manager's order, each with its dishes.
 * A dish whose category was archived is not lost: search still finds it.
 */
export function byCategory(
  categories: readonly MenuCategory[],
  items: readonly MenuItem[],
): CategoryItems[] {
  const grouped = new Map<string, MenuItem[]>();
  for (const item of items) {
    const list = grouped.get(item.category_id);
    if (list) list.push(item);
    else grouped.set(item.category_id, [item]);
  }
  return categories
    .map((category) => ({ category, items: grouped.get(category.id) ?? [] }))
    .filter(({ items: inCategory }) => inCategory.length > 0);
}

/** A dish that can be tapped onto an order now. The manager marks the others as sold out. */
export function isAvailable(item: MenuItem): boolean {
  return item.is_active !== false && item.is_available !== false;
}
