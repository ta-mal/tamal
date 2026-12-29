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
    // #1930: the off-menu item is never found: it is offered from an empty search instead.
    entries: items
      .filter((item) => item.off_menu !== true)
      .map((item) => ({
        item,
        words: [
          ...wordsOf(item.name),
          ...wordsOf(item.short_name ?? ''),
          ...wordsOf(item.sku ?? ''),
        ],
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
  // TM-1930: each word typed is also tried as its singular ("quesadillas", "limones").
  const forms = typed.map((part) => {
    const one = singular(part);
    return one === part ? [part] : [part, one];
  });
  const starts = (words: readonly string[], i: number) =>
    (forms[i] ?? []).some((form) => words.some((word) => word.startsWith(form)));
  const has = (words: readonly string[], i: number) =>
    (forms[i] ?? []).some((form) => words.some((word) => word.includes(form)));
  const exacts: MenuItem[] = [];
  const prefixes: MenuItem[] = [];
  const contains: MenuItem[] = [];
  const told: MenuItem[] = [];
  const wanted = new Set(typed.map(singular));
  for (const { item, words, info } of index.entries) {
    let every = true;
    let prefix = true;
    for (let i = 0; i < typed.length; i++) {
      if (starts(words, i)) continue;
      prefix = false;
      if (!has(words, i)) {
        every = false;
        break;
      }
    }
    if (every && prefix) {
      // Exact: the name is made of the words typed and nothing else ("Quesadillas").
      const named = wordsOf(item.name).map(singular);
      const exact =
        named.length > 0 &&
        named.every((w) => wanted.has(w)) &&
        wanted.size === new Set(named).size;
      (exact ? exacts : prefixes).push(item);
    } else if (every) contains.push(item);
    else if (info.length > 0 && typed.every((_, i) => starts([...words, ...info], i))) {
      told.push(item);
    }
  }
  return [...exacts, ...prefixes, ...contains, ...told];
}

/** A Spanish plural without its ending, for search only: "quesadillas" to "quesadilla",
 * "limones" to "limon" (-es after a consonant). Short words are left alone. */
export function singular(word: string): string {
  if (word.length > 4 && word.endsWith('es') && !'aeiou'.includes(word.charAt(word.length - 3))) {
    return word.slice(0, -2);
  }
  if (word.length > 3 && word.endsWith('s')) return word.slice(0, -1);
  return word;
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
    if (item === undefined || item.off_menu === true || shown.includes(item)) continue;
    shown.push(item);
    if (shown.length === limit) break;
  }
  return shown;
}

/** A dish that can be tapped onto an order now. The manager marks the others as sold out. */
export function isAvailable(item: MenuItem): boolean {
  return item.is_active !== false && item.is_available !== false;
}

/** #1930 (proposed): the hidden item a dish not on the menu is rung as; never a tile. */
export const isOffMenu = (item: MenuItem): boolean => item.off_menu === true;

/** #1930: the catalog's active off-menu item, which the empty search offers; none: no offer. */
export function offMenuItemOf(items: readonly MenuItem[]): MenuItem | undefined {
  return items.find((item) => isOffMenu(item) && item.is_active !== false);
}

/** #1930: the categories as the menu shows them: without the off-menu item (and so its counts). */
export function menuSections<T extends { items: MenuItem[] }>(sections: readonly T[]): T[] {
  return sections
    .map((section) => ({ ...section, items: section.items.filter((item) => !isOffMenu(item)) }))
    .filter((section) => section.items.length > 0);
}
