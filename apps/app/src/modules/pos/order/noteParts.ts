/** The longest note a line takes. */
export const NOTE_MAX = 80;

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
  return `${[...parts, quick].join(', ')}, `.slice(0, NOTE_MAX);
}
