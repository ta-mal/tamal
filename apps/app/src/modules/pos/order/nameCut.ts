/**
 * TM-2207 (waiter loop r143): a dish's name too long for two rows is cut in the middle, so its end
 * ("(chica)", "(grande)", "con pollo") stays in sight; the screen draws the cut text and the
 * full name stays in the element for a screen reader. The limits are rough widths in letters of
 * the narrowest screens' two rows (a 360 px phone's tile, a 1024 px tablet's order list), where a
 * capital counts more than a small letter: a name over the limit is cut, a shorter one keeps the
 * CSS's own two-row clamp.
 */
export const TILE_NAME_MAX = 24;
export const ROW_NAME_MAX = 40;

const GAP = ' … ';
/** The most of the end that is kept: a bracketed group or the last words. */
const TAIL_MAX = 16;
const CAPITAL = 1.4;

/** A letter's share of a row: capitals and digits are wider than small letters. */
function widthOf(text: string): number {
  let width = 0;
  for (const letter of text) {
    width += letter !== letter.toLowerCase() || /\d/.test(letter) ? CAPITAL : 1;
  }
  return width;
}

/** The end to keep: the bracketed group the name ends with, else the last whole words. */
function tailOf(letters: string[]): string {
  const name = letters.join('');
  if (name.endsWith(')')) {
    const open = name.lastIndexOf('(');
    if (open > 0 && letters.length - Array.from(name.slice(0, open)).length <= TAIL_MAX) {
      return name.slice(open);
    }
  }
  const window = letters.slice(-TAIL_MAX).join('');
  const space = window.indexOf(' ');
  // Whole words only; a single long word is kept by its last letters.
  return space >= 0 ? window.slice(space + 1) : window;
}

/** `name` cut in the middle to a width of `max` small letters, or null when it already fits. */
export function cutMiddle(name: string, max: number): string | null {
  const full = name.trim();
  if (widthOf(full) <= max) return null;
  let tail = tailOf(Array.from(full));
  // The end may take half the room at most (a bracket in capitals is wide).
  while (widthOf(tail) > max / 2 && tail.includes(' ')) tail = tail.slice(tail.indexOf(' ') + 1);
  while (widthOf(tail) > max / 2 && tail.length > 1) tail = Array.from(tail).slice(1).join('');
  const room = max - widthOf(tail) - widthOf(GAP);
  let start = '';
  for (const letter of full) {
    if (start !== '' && widthOf(start + letter) > room) break;
    start += letter;
  }
  // Back to the last whole word, unless that leaves almost nothing of the start.
  const word = start.lastIndexOf(' ');
  const wholeWord = full.slice(start.length, start.length + 1) === ' ';
  const head = word >= 6 && !wholeWord ? start.slice(0, word) : start;
  return `${head.trimEnd()}${GAP}${tail}`;
}

export { widthOf };
