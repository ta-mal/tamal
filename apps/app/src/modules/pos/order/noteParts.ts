import { TABLE_NOTE_MAX } from '../../../local/tableNote';

/** The longest note a line takes. */
export const NOTE_MAX = 80;

/** TM-2271: a counter ("72/80") shows from this many characters. */
export const NOTE_COUNT_FROM = 60;

/** The counter's text, or null while the note is short. */
export const countShown = (note: string): string | null =>
  note.length >= NOTE_COUNT_FROM ? `${note.length}/${NOTE_MAX}` : null;

/**
 * TM-2271: what a dish note's field holds after a change. The first 80 characters stay the note;
 * what was typed or pasted beyond goes to `spill`, never dropped. Typed at the end it follows
 * what already spilled; typed in the middle, the character pushed out comes before it. A space
 * alone is nothing to move.
 */
export function typeNote(
  value: string,
  spill: string,
  atEnd: boolean,
): { note: string; spill: string } {
  if (value.length <= NOTE_MAX) return { note: value, spill };
  let at = NOTE_MAX;
  const last = value.charCodeAt(at - 1);
  // Never split an emoji: its two halves go together.
  if (last >= 0xd800 && last <= 0xdbff) at -= 1;
  const over = value.slice(at);
  if (over.trim() === '') return { note: value.slice(0, at), spill };
  return { note: value.slice(0, at), spill: atEnd ? spill + over : over + spill };
}

/**
 * TM-2271: the table note with the overflow appended after what it already says. `null` when the
 * result would pass the table note's 500 characters: nothing is cut, the overflow stays.
 */
export function moveOverflow(table: string | null, overflow: string): string | null {
  const text = overflow.trim();
  const existing = (table ?? '').trim();
  const joined = existing === '' ? text : text === '' ? existing : `${existing}, ${text}`;
  return joined.length <= TABLE_NOTE_MAX ? joined : null;
}

/** The parts of a note, as the ready-made notes add and remove them: "Sin cebolla, Bien dorado". */
export const partsOf = (note: string) =>
  note
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

/**
 * The note as it is saved and sent to the kitchen (#1796): trimmed, one ", " between parts, never
 * a dangling one. The length limit is applied first and the cut part cleaned again.
 */
export function normalizeNote(note: string): string {
  return partsOf(partsOf(note).join(', ').slice(0, NOTE_MAX)).join(', ');
}

/**
 * Adds a ready-made note to a note, or takes it off when it is already there. A chip added leaves
 * ", " after it, so what the waiter types next starts a new part (#1796); it is dropped on save.
 */
export function toggleNote(note: string, quick: string): string {
  const parts = partsOf(note);
  if (parts.includes(quick)) return parts.filter((part) => part !== quick).join(', ');
  // TODO: #2274 a chip that does not fit is cut here with no word; say so or let it wait.
  return `${[...parts, quick].join(', ')}, `.slice(0, NOTE_MAX);
}
