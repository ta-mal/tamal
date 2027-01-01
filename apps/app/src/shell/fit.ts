import type { Destination } from '../modules/access';

/**
 * How many entries the phone's bottom bar shows before the rest goes behind "Más".
 *
 * A bottom bar holds five things at most (DESIGN.md, Apple and Material agree).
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

/** The navigation of one side of the app: the office (the business and its settings) or the POS. */
export interface Side {
  /** What the rail lists, and what the phone's bar does. */
  rail: Destination[];
  bar: Destination[];
  /** What "Más" opens from each one. */
  railMore: Destination[];
  barMore: Destination[];
  /** Where the button to the other side leads; undefined for who has only this one. */
  across: Destination | undefined;
}

export const inPos = (d: Destination): boolean => d.group === 'pos';

/** The two sides never mix: `pos` says which one is on screen. */
export function sideOf(destinations: readonly Destination[], pos: boolean): Side {
  const here = destinations.filter((d) => inPos(d) === pos);
  const across = destinations.find((d) => inPos(d) !== pos);
  if (pos) {
    // the way back to the office keeps its place in the bar
    const slots = across === undefined ? TAB_BAR_SLOTS : TAB_BAR_SLOTS - 1;
    const { shown, overflow } = fitToSlots(here, slots);
    return { rail: here, bar: shown, railMore: [], barMore: overflow, across };
  }
  return {
    rail: here.filter((d) => d.module.more !== true),
    bar: here.filter((d) => d.module.more === undefined),
    railMore: here.filter((d) => d.module.more === true),
    barMore: here.filter((d) => d.module.more !== undefined),
    across,
  };
}
