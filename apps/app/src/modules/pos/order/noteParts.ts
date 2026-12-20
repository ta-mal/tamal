/** The longest note a line takes. */
export const NOTE_MAX = 80;

/** The parts of a note, as the ready-made notes add and remove them: "Sin cebolla, Bien dorado". */
export const partsOf = (note: string) =>
  note
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

/** Adds a ready-made note to a note, or takes it off when it is already there. */
export function toggleNote(note: string, quick: string): string {
  const parts = partsOf(note);
  const next = parts.includes(quick) ? parts.filter((part) => part !== quick) : [...parts, quick];
  return next.join(', ').slice(0, NOTE_MAX);
}
