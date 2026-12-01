/**
 * Text encoding for thermal printers.
 *
 * ESC/POS printers do not speak UTF-8. They print one byte per character from a "code page"
 * chosen with `ESC t n`. Spanish needs á é í ó ú ü ñ ¿ ¡ in both cases, which the power-on
 * default (PC437) does not fully have: it lacks Á Í Ó Ú, and kitchen tickets are upper case.
 */

export type CodePage = 'cp850' | 'cp858' | 'cp1252';

/** Bytes 0x80 to 0xFF of PC850 (Multilingual Latin I), in order. */
const CP850_HIGH =
  'ÇüéâäàåçêëèïîìÄÅ' +
  'ÉæÆôöòûùÿÖÜø£Ø×ƒ' +
  'áíóúñÑªº¿®¬½¼¡«»' +
  '░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐' +
  '└┴┬├─┼ãÃ╚╔╩╦╠═╬¤' +
  'ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀' +
  'ÓßÔÒõÕµþÞÚÛÙýÝ¯´' +
  '\u00AD±‗¾¶§÷¸°¨·¹³²■\u00A0';

/** Bytes 0x80 to 0x9F of Windows-1252. `\0` marks the five unassigned positions. */
const CP1252_C1 = '€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ';

/** What to print when the code page lacks a character. Tried before giving up with `?`. */
const FALLBACKS: Readonly<Record<string, string>> = {
  '‘': "'",
  '’': "'",
  '“': '"',
  '”': '"',
  '–': '-',
  '—': '-',
  '…': '...',
  '•': '*',
  '€': 'EUR',
  '\u00A0': ' ',
  '\t': ' ',
};

function buildTable(page: CodePage): Map<string, number> {
  const table = new Map<string, number>();
  if (page === 'cp1252') {
    for (const [i, ch] of Array.from(CP1252_C1).entries()) {
      if (ch !== '\0') table.set(ch, 0x80 + i);
    }
    // 0xA0 to 0xFF are the same as Unicode (Latin-1).
    for (let code = 0xa0; code <= 0xff; code++) table.set(String.fromCharCode(code), code);
    return table;
  }
  for (const [i, ch] of Array.from(CP850_HIGH).entries()) table.set(ch, 0x80 + i);
  if (page === 'cp858') {
    // PC858 is PC850 with the euro sign where the dotless i was.
    table.delete('ı');
    table.set('€', 0xd5);
  }
  return table;
}

const tables = new Map<CodePage, Map<string, number>>();

function tableFor(page: CodePage): Map<string, number> {
  let table = tables.get(page);
  if (!table) {
    table = buildTable(page);
    tables.set(page, table);
  }
  return table;
}

function encodeChar(ch: string, table: Map<string, number>, out: number[]): boolean {
  const code = ch.codePointAt(0) ?? 0x3f;
  if (code === 0x0a || (code >= 0x20 && code <= 0x7e)) {
    out.push(code);
    return true;
  }
  const byte = table.get(ch);
  if (byte !== undefined) {
    out.push(byte);
    return true;
  }
  return false;
}

/**
 * Encodes text as one byte per character in the given code page.
 *
 * A character the page lacks becomes its fallback (curly quotes turn straight) or `?`, so the
 * result always has as many bytes as printed columns and layouts stay aligned.
 */
export function encodeText(text: string, page: CodePage): Uint8Array {
  const table = tableFor(page);
  const out: number[] = [];
  // NFC first: "n" followed by a combining tilde must become the single character "ñ".
  for (const ch of text.normalize('NFC')) {
    if (ch === '\r') continue;
    if (encodeChar(ch, table, out)) continue;
    const fallback = FALLBACKS[ch];
    if (fallback === undefined) {
      out.push(0x3f);
      continue;
    }
    for (const f of fallback) encodeChar(f, table, out);
  }
  return Uint8Array.from(out);
}

/** How many columns the text takes on paper at normal width. */
export function printedWidth(text: string, page: CodePage): number {
  return encodeText(text, page).length;
}
