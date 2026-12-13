/**
 * How many entries the phone's bottom bar shows before the rest goes behind "Más".
 *
 * A bottom bar holds five things at most (DESIGN.md, Apple and Material agree). The rail of a
 * tablet or a computer has room for every place and scrolls if it must, so it needs no "Más".
 */
export const TAB_BAR_SLOTS = 5;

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
