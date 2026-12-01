/**
 * How many entries a navigation bar shows before the rest goes behind "Más".
 *
 * The bottom bar of a phone holds five things at most (Apple and Material agree), and the last
 * is always the account, so four are left for places. The rail of a tablet holds seven.
 */
export const TAB_BAR_SLOTS = 4;
export const RAIL_SLOTS = 7;

export interface Fitted<T> {
  shown: T[];
  /** What "Más" opens. Empty when everything fits, and then there is no "Más". */
  overflow: T[];
}

/** Everything when it fits; otherwise "Más" takes the last slot. Order is never changed. */
export function fitToSlots<T>(items: readonly T[], slots: number): Fitted<T> {
  if (items.length <= slots) return { shown: [...items], overflow: [] };
  return { shown: items.slice(0, slots - 1), overflow: items.slice(slots - 1) };
}
