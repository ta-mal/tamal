import type { MenuCategory } from '@tamal/api-client';
import { type Move, moveInOrder } from './floor';

/**
 * The rules of the "Categorías" tab (TM-1934), with no screen in them. The tablet lists the
 * categories `ORDER BY sort_order, name, id` (plain comparison), so this screen shows them in
 * the same order: what a manager sees is what the waiter gets.
 */

const plain = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The categories as the tablet shows them, left to right. */
export function orderedCategories(rows: readonly MenuCategory[]): MenuCategory[] {
  return [...rows].sort(
    (a, b) =>
      (a.sort_order ?? 0) - (b.sort_order ?? 0) || plain(a.name, b.name) || plain(a.id, b.id),
  );
}

/**
 * What to send to put `id` first: every row takes its place in the list as its number, and only
 * the rows whose number changes are listed, the moved one first. Nothing when it is first
 * already or unknown.
 */
export function moveToFirst(shown: readonly MenuCategory[], id: string): Move[] {
  const from = shown.findIndex((r) => r.id === id);
  const moved = shown[from];
  if (from < 1 || moved === undefined) return [];
  const next = [moved, ...shown.filter((r) => r.id !== id)];
  const changes = next
    .map((r, index) => ({ id: r.id, sort_order: index, was: r.sort_order ?? 0 }))
    .filter((r) => r.sort_order !== r.was)
    .map(({ id: rowId, sort_order }) => ({ id: rowId, sort_order }));
  return [...changes.filter((c) => c.id === id), ...changes.filter((c) => c.id !== id)];
}

/** One place up (-1) or down (+1): the same rule the floor and station lists use. */
export function moveCategory(shown: readonly MenuCategory[], id: string, by: -1 | 1): Move[] {
  return moveInOrder(shown, id, by);
}

/** How many active dishes each category holds: the server refuses to hide one that has any. */
export function dishCounts(
  items: readonly { category_id: string; is_active?: boolean | undefined }[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.is_active === false) continue;
    counts.set(item.category_id, (counts.get(item.category_id) ?? 0) + 1);
  }
  return counts;
}
