import { useEffect, useState, useSyncExternalStore } from 'react';
import { wordsOf } from '../modules/pos/order/dishInfo';
import { markWrites } from './availability';
import { type MenuEntry, type MenuSection, readMenu } from './queries';
import { localDb, useSyncState } from './store';

/**
 * #1664 (proposed, recommended default "cocina-agota"): what Cocina's "Agotar" and "Agotados"
 * read: today's menu on this tablet, as the waiters' tablets show it. Never the network.
 */

/** The dishes sold out now, in the menu's order. */
export function soldOutDishes(sections: readonly MenuSection[]): MenuEntry[] {
  return sections.flatMap((section) => section.items.filter((item) => !item.available));
}

/**
 * The dishes whose name has every word typed, accents forgiven ("pina" finds "Agua de piña"):
 * first those where each word typed starts a word of the name, then those that only contain it.
 * A blank search lists nothing.
 */
export function dishesMatching(sections: readonly MenuSection[], query: string): MenuEntry[] {
  const typed = wordsOf(query);
  if (typed.length === 0) return [];
  const starts: MenuEntry[] = [];
  const contains: MenuEntry[] = [];
  for (const item of sections.flatMap((section) => section.items)) {
    const words = wordsOf(item.name);
    if (typed.every((part) => words.some((word) => word.startsWith(part)))) starts.push(item);
    else if (typed.every((part) => words.some((word) => word.includes(part)))) contains.push(item);
  }
  return [...starts, ...contains];
}

/** The menu, read again after every sync and every mark made on this tablet. Null until read. */
export function useMarkMenu(): MenuSection[] | null {
  const { changes, hasSnapshot } = useSyncState();
  const marks = useSyncExternalStore(markWrites.subscribe, markWrites.getCount);
  const [sections, setSections] = useState<MenuSection[] | null>(null);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then((db) => (hasSnapshot === false ? [] : readMenu(db)))
      .then(
        (read) => {
          if (!stopped) setSections(read);
        },
        () => {
          // No database yet: nothing to list; the next sync reads again.
          if (!stopped) setSections([]);
        },
      );
    return () => {
      stopped = true;
    };
  }, [changes, hasSnapshot, marks]);
  return sections;
}
