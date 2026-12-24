import type { MenuItem } from '@tamal/api-client';

export { TOP_SELLERS_SHOWN } from '../../../local/topSellers';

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
