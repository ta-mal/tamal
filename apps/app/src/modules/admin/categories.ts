import type { MenuCategory } from '@tamal/api-client';
import { type Move, moveInOrder, nextSortOrder } from './floor';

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
export function moveToFirst(all: readonly MenuCategory[], id: string): Move[] {
  const shown = asTablet(all, id);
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

/**
 * The list a move works on: hidden categories are no tab on the tablet, so a visible one moves
 * among the visible ones only (a move past a hidden neighbour would change nothing there). A
 * hidden one moves in the whole list.
 */
function asTablet(all: readonly MenuCategory[], id: string): readonly MenuCategory[] {
  const mine = all.find((r) => r.id === id);
  return mine?.is_active === false ? all : all.filter((r) => r.is_active !== false);
}

/** One place up (-1) or down (+1) among the categories the tablet shows. */
export function moveCategory(all: readonly MenuCategory[], id: string, by: -1 | 1): Move[] {
  return moveInOrder(asTablet(all, id), id, by);
}

export function canMove(all: readonly MenuCategory[], id: string, by: -1 | 1): boolean {
  return moveCategory(all, id, by).length > 0;
}

export function canMoveFirst(all: readonly MenuCategory[], id: string): boolean {
  const shown = asTablet(all, id);
  return shown.findIndex((r) => r.id === id) > 0;
}

/** What puts every row a move touched back on the number it had. */
export function undoMoves(all: readonly MenuCategory[], moves: readonly Move[]): Move[] {
  return moves.flatMap((m) => {
    const row = all.find((r) => r.id === m.id);
    return row === undefined ? [] : [{ id: m.id, sort_order: row.sort_order ?? 0 }];
  });
}

/** The number for a new category: after every other, hidden ones included. */
export function newCategoryOrder(rows: readonly MenuCategory[]): number {
  return nextSortOrder(rows);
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
