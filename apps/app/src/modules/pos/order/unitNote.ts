import { NOTE_MAX, partsOf } from './noteParts';

/** The most numbers the "¿A cuántos?" row shows (the last one is always "todos"). */
const ROW_MAX = 12;

/**
 * #1865 (proposed): how many things a note on this line can be about. A dish sold as "(orden de
 * 3)" is 3 units a line, and a line of quantity 2 of it is 6. Any other dish is its quantity.
 */
export function unitsOf(dishName: string, qty: number): number {
  const order = /\(orden de (\d+)\)/i.exec(dishName);
  const per = order?.[1] === undefined ? 1 : Number(order[1]);
  const each = Number.isSafeInteger(per) && per >= 1 ? per : 1;
  return each * Math.max(1, Math.floor(qty));
}

/** The numbers on the "¿A cuántos?" row: 1 up to the units, the last being "todos". */
export function countChoices(units: number): number[] {
  if (units <= ROW_MAX) return Array.from({ length: units }, (_, i) => i + 1);
  return [...Array.from({ length: ROW_MAX - 1 }, (_, i) => i + 1), units];
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * The quick note for some of the units: "2 sin cebolla". For all of them it is the quick note
 * itself, as before, so a single-unit dish and a "todos" tap save the same text.
 */
export function unitNote(quick: string, count: number, units: number): string {
  return count >= units ? quick : `${String(count)} ${lowerFirst(quick)}`;
}

/**
 * The note without its counted quick notes ("2 sin cebolla"): when the quantity changes they no
 * longer say what they did, so the waiter picks them again. Other parts stay.
 */
export function withoutCounted(note: string, quickNotes: readonly string[]): string {
  const counted = quickNotes.map((quick) => lowerFirst(quick));
  const parts = partsOf(note);
  const kept = parts.filter(
    (part) => !(/^\d+ /.test(part) && counted.includes(part.replace(/^\d+ /, ''))),
  );
  // Nothing dropped: the note stays as it is, with the ", " a chip leaves for the next typed part.
  return kept.length === parts.length ? note : kept.join(', ');
}

/**
 * TM-2317 (proposed): the counts "Solo 2 · Solo 1" the notice offers after a quick note was added
 * for all the units: one less than all, and one (nothing for a dish of one unit).
 */
export function narrowCounts(units: number): number[] {
  if (units <= 1) return [];
  return units === 2 ? [1] : [units - 1, 1];
}

/** The first quick note that the note holds for all the units (not "2 sin cebolla"). */
export function wholeQuick(
  note: string | null | undefined,
  quickNotes: readonly string[],
): string | undefined {
  const parts = partsOf(note ?? '');
  return quickNotes.find((quick) => parts.includes(quick));
}

/**
 * The note with its quick part for all the units made "2 sin cebolla"; the rest stays. A note
 * that would go past the 80 characters (TM-2271) stays as it is: nothing is cut.
 */
export function narrowNote(note: string, quick: string, count: number, units: number): string {
  const narrowed = partsOf(note)
    .map((part) => (part === quick ? unitNote(quick, count, units) : part))
    .join(', ');
  return narrowed.length > NOTE_MAX ? note : narrowed;
}

/** Whether "Solo N" has room in the note, so the notice never offers a tap that does nothing. */
export function canNarrow(note: string, quick: string, units: number): boolean {
  return narrowNote(note, quick, Math.max(1, units - 1), units) !== note;
}

/** The part of a note that is this quick note, for all or for some units; undefined if none. */
export function quickPartOf(note: string, quick: string): string | undefined {
  const own = lowerFirst(quick);
  return partsOf(note).find(
    (part) => part === quick || (/^\d+ /.test(part) && part.replace(/^\d+ /, '') === own),
  );
}
