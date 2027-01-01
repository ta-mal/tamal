/**
 * Text encoding for thermal printers.
 *
 * ESC/POS printers do not speak UTF-8. They print one byte per character from a "code page"
 * chosen with a command (`ESC t n` in ESC/POS, `ESC GS t n` on a Star in its own mode).
 * Spanish needs á é í ó ú ü ñ ¿ ¡ in both cases, which the power-on default (PC437) does not
 * fully have: it lacks Á Í Ó Ú, and kitchen tickets are upper case.
 *
 * `ascii` is the page of last resort: no byte above 0x7E is ever sent, so a printer whose
 * code pages are numbered differently (or that is stuck in a Chinese character mode) still
 * prints something a cook can read: "Piña" becomes "Pina".
 *
 * The tables are the published ones: PC437 and PC850 as in Epson's character code tables
 * (pages 0 and 2; TM-T88V Technical Reference Guide, appendix "Character Code Tables"), PC858
 * is PC850 with the euro sign at 0xD5, and Windows-1252 is Microsoft's.
 */

export type CodePage = 'cp850' | 'cp858' | 'cp1252' | 'cp437' | 'ascii';

/** Bytes 0x80 to 0xFF of PC850 (Multilingual Latin I), in order. */
const CP850_HIGH =
  'ÇüéâäàåçêëèïîìÄÅ' +
  'ÉæÆôöòûùÿÖÜø£Ø×ƒ' +
  'áíóúñÑªº¿®¬½¼¡«»' +
  '░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐' +
  '└┴┬├─┼ãÃ╚╔╩╦╠═╬¤' +
  'ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀' +
  'ÓßÔÒõÕµþÞÚÛÙýÝ¯´' +
  '­±‗¾¶§÷¸°¨·¹³²■ ';

/** Bytes 0x80 to 0xFF of PC437 (USA, Standard Europe), in order. */
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅ' +
  'ÉæÆôöòûùÿÖÜ¢£¥₧ƒ' +
  'áíóúñÑªº¿⌐¬½¼¡«»' +
  '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
  '└┴┬├─┼╞╟╚╔╩╦╠═╬╧' +
  '╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
  'αßΓπΣσµτΦΘΩδ∞φε∩' +
  '≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

/** Bytes 0x80 to 0x9F of Windows-1252. `\0` marks the five unassigned positions. */
const CP1252_C1 = '€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ';

/** What to print when the code page lacks a character. Tried before stripping accents. */
const FALLBACKS: Readonly<Record<string, string>> = {
  '‘': "'",
  '’': "'",
  '“': '"',
  '”': '"',
  '«': '"',
  '»': '"',
  '–': '-',
  '—': '-',
  '…': '...',
  '→': '->', // TM-2258: "Fondo corregido: $50.00 → $500.00"
  '•': '*',
  '·': '.',
  '×': 'x',
  '€': 'EUR',
  '¿': '?',
  '¡': '!',
  º: 'o',
  ª: 'a',
  '°': 'o',
  ' ': ' ',
  '\t': ' ',
};

function buildTable(page: CodePage): Map<string, number> {
  const table = new Map<string, number>();
  if (page === 'ascii') return table;
  if (page === 'cp1252') {
    for (const [i, ch] of Array.from(CP1252_C1).entries()) {
      if (ch !== '\0') table.set(ch, 0x80 + i);
    }
    // 0xA0 to 0xFF are the same as Unicode (Latin-1).
    for (let code = 0xa0; code <= 0xff; code++) table.set(String.fromCharCode(code), code);
    return table;
  }
  const high = page === 'cp437' ? CP437_HIGH : CP850_HIGH;
  for (const [i, ch] of Array.from(high).entries()) table.set(ch, 0x80 + i);
  if (page === 'cp858') {
    // PC858 is PC850 with the euro sign where the dotless i was.
    table.delete('ı');
    table.set('€', 0xd5);
  }
  return table;
}

const tables = new Map<CodePage, Map<string, number>>();
const reverseTables = new Map<CodePage, Map<number, string>>();

function tableFor(page: CodePage): Map<string, number> {
  let table = tables.get(page);
  if (!table) {
    table = buildTable(page);
    tables.set(page, table);
  }
  return table;
}

function isPlain(code: number): boolean {
  return code === 0x0a || (code >= 0x20 && code <= 0x7e);
}

function has(ch: string, table: Map<string, number>): boolean {
  return isPlain(ch.codePointAt(0) ?? 0) || table.has(ch);
}

/** "Á" is "A" plus an accent: without the accent it is still the right letter. */
function withoutAccent(ch: string): string {
  return ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * The text as the printer will print it: every character is one the code page has, so one
 * character is one byte and one column.
 *
 * A character the page lacks becomes, in this order: its replacement (curly quotes turn
 * straight, "€" becomes "EUR"), the same letter without its accent ("Á" becomes "A" on
 * PC437), or `?`. Nothing is ever dropped silently, so a layout stays aligned and the
 * on-screen preview shows exactly the substitution the paper will have.
 */
export function toPrintable(text: string, page: CodePage): string {
  const table = tableFor(page);
  let out = '';
  // NFC first: "n" followed by a combining tilde must become the single character "ñ".
  for (const ch of text.normalize('NFC')) {
    if (ch === '\r') continue;
    // A space that does not break on a screen is a plain space on paper, where the app
    // decides every line break itself.
    if (ch === ' ') {
      out += ' ';
      continue;
    }
    if (has(ch, table)) {
      out += ch;
      continue;
    }
    const candidates = [FALLBACKS[ch], withoutAccent(ch)];
    const replacement = candidates.find(
      (candidate) =>
        candidate !== undefined &&
        candidate !== '' &&
        Array.from(candidate).every((c) => has(c, table)),
    );
    out += replacement ?? '?';
  }
  return out;
}

/**
 * Encodes text as one byte per character in the given code page. What the page lacks is
 * replaced first (`toPrintable`), so the result always has as many bytes as printed columns.
 */
export function encodeText(text: string, page: CodePage): Uint8Array {
  const table = tableFor(page);
  const out: number[] = [];
  for (const ch of toPrintable(text, page)) {
    const code = ch.codePointAt(0) ?? 0x3f;
    out.push(isPlain(code) ? code : (table.get(ch) ?? 0x3f));
  }
  return Uint8Array.from(out);
}

/** The character a byte prints as in the given page: the tests read a job back with it. */
export function decodeByte(byte: number, page: CodePage): string {
  if (byte < 0x80) return String.fromCharCode(byte);
  let reverse = reverseTables.get(page);
  if (!reverse) {
    reverse = new Map([...tableFor(page)].map(([ch, code]) => [code, ch]));
    reverseTables.set(page, reverse);
  }
  return reverse.get(byte) ?? '?';
}

/** How many columns the text takes on paper at normal width. */
export function printedWidth(text: string, page: CodePage): number {
  return Array.from(toPrintable(text, page)).length;
}
