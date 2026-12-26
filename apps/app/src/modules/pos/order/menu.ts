import type { MenuItem } from '@tamal/api-client';
import { infoWords, wordsOf } from './dishInfo';

export { TOP_SELLERS_SHOWN } from '../../../local/topSellers';

/**
 * The menu as the order screen browses it: by category, and by a search that forgives accents
 * and capitals ("limon" finds "Agua de limón"). Pure functions; the screen keeps the index
 * between keystrokes so typing costs one pass over short strings.
 */

export { fold } from './dishInfo';

export interface SearchIndex {
  entries: readonly {
    item: MenuItem;
    words: readonly string[];
    /** #1544: the description's words and the allergens' words ("cacahuate", "nuez"). */
    info: readonly string[];
  }[];
}

/** Built once per menu: each dish with the words of its name, its short name and its code, and
 * (#1544) the words of what it has and of its allergens. */
export function indexMenu(items: readonly MenuItem[]): SearchIndex {
  return {
    entries: items.map((item) => ({
      item,
      words: [...wordsOf(item.name), ...wordsOf(item.short_name ?? ''), ...wordsOf(item.sku ?? '')],
      info: infoWords(item),
    })),
  };
}

/**
 * The dishes that match every word typed, in the menu's order, with the ones where a word of
 * the dish starts with what was typed first ("tac" puts "Taco al pastor" before "Costra de
 * taco"). After them (#1544), the dishes where every word typed begins a word of the name, of
 * what the dish has or of its allergens ("cacahuate" finds the tacos served with salsa macha).
 * A blank query matches nothing: the screen then shows a category.
 */
export function search(index: SearchIndex, query: string): MenuItem[] {
  const typed = wordsOf(query);
  if (typed.length === 0) return [];
  const starts: MenuItem[] = [];
  const contains: MenuItem[] = [];
  const told: MenuItem[] = [];
  for (const { item, words, info } of index.entries) {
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
    else if (
      info.length > 0 &&
      typed.every((part) => [...words, ...info].some((word) => word.startsWith(part)))
    ) {
      told.push(item);
    }
  }
  return [...starts, ...contains, ...told];
}

/**
 * The "Lo más pedido" tab (#1243): the ranked dish ids as dishes of today's menu, at most
 * `limit`. A dish that left the menu (archived, gone) is skipped and the next one takes its
 * place; a sold-out dish stays, greyed like anywhere else. Nothing ranked: no tab.
 */
export function topSellerItems(
  ranked: readonly string[],
  menu: readonly MenuItem[],
  limit: number,
): MenuItem[] {
  const byId = new Map(menu.map((item) => [item.id, item] as const));
  const shown: MenuItem[] = [];
  for (const id of ranked) {
    const item = byId.get(id);
    if (item === undefined || shown.includes(item)) continue;
    shown.push(item);
    if (shown.length === limit) break;
  }
  return shown;
}

/** A dish that can be tapped onto an order now. The manager marks the others as sold out. */
export function isAvailable(item: MenuItem): boolean {
  return item.is_active !== false && item.is_available !== false;
}
