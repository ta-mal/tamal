/**
 * TM-2207 (waiter loop r143): a dish's name too long for two rows is cut in the middle, so its end
 * ("(chica)", "(grande)", "con pollo") stays in sight; the screen draws the cut text and the
 * full name stays in the element for a screen reader. These are rough widths in letters (the
 * rows are two lines at the design's sizes): a name over the limit is cut, a shorter one keeps
 * the CSS's own two-row clamp.
 */
export const TILE_NAME_MAX = 32;
export const ROW_NAME_MAX = 44;

const GAP = ' … ';
/** The most of the end that is kept: a bracketed group or the last words. */
const TAIL_MAX = 16;

/** The end to keep: the bracketed group the name ends with, else the last whole words. */
function tailOf(name: string): string {
  if (name.endsWith(')')) {
    const open = name.lastIndexOf('(');
    if (open > 0 && name.length - open <= TAIL_MAX) return name.slice(open);
  }
  const window = name.slice(-TAIL_MAX);
  const space = window.indexOf(' ');
  // Whole words only; a single long word is kept by its last letters.
  return space >= 0 ? window.slice(space + 1) : window;
}

/** `name` cut in the middle to at most `max` letters, or null when it already fits. */
export function cutMiddle(name: string, max: number): string | null {
  const full = name.trim();
  if (full.length <= max) return null;
  const tail = tailOf(full);
  const room = max - tail.length - GAP.length;
  const start = full.slice(0, Math.max(room, 1));
  // Back to the last whole word, unless that leaves almost nothing of the start.
  const word = start.lastIndexOf(' ');
  const head = word >= 6 && full[room] !== ' ' ? start.slice(0, word) : start;
  return `${head.trimEnd()}${GAP}${tail}`;
}
