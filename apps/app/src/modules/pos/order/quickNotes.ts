/**
 * #1201: the one-tap notes of the note sheet. The location's own list when it has one; with none
 * (the default) the app's starter list, so a location that never set any still has chips.
 */
export function quickNotesOf(
  own: readonly string[],
  starters: readonly string[],
): readonly string[] {
  return own.length > 0 ? own : starters;
}
