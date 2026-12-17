import { type CodePage, toPrintable } from './codepage';
import type { PrinterProfile } from './profile';
import {
  QR_MAX_CHARS,
  type RowBlock,
  type TextBlock,
  type Ticket,
  type TicketBlock,
  type TicketSize,
} from './ticket';

/**
 * Lays a ticket out for one paper width and one code page: wrapping, columns and alignment
 * are decided here, once, as a list of lines. Both renderers start from this list (the bytes
 * for the printer in `encode.ts`, the on-screen preview in the app), so what a person sees on
 * the screen is what the paper will carry, including the replacement of a character the
 * printer's code page lacks.
 */

/** One printed line. Its text never exceeds the line's width and has no line break. */
export interface ComposedLine {
  /** Blank cells before the text, at this line's character width. Never inverted. */
  pad: number;
  /** Only characters the code page has: one character, one byte, one cell. */
  text: string;
  bold: boolean;
  size: TicketSize;
  invert: boolean;
  /** A QR code instead of text: the printer draws it centred from this ASCII text. */
  qr?: string;
}

export interface ComposedTicket {
  /** Characters per line at normal size. */
  columns: number;
  lines: ComposedLine[];
}

const WIDTH_SCALE: Readonly<Record<TicketSize, 1 | 2>> = { normal: 1, tall: 1, wide: 2, big: 2 };

/** How many characters of this size fit on a line. */
export function cellsPerLine(columns: number, size: TicketSize): number {
  return Math.max(1, Math.floor(columns / WIDTH_SCALE[size]));
}

const length = (value: string): number => Array.from(value).length;

/**
 * Splits text into lines, breaking at spaces when it can. `widthOf(n)` is the room on line
 * `n`, so a first line can be shorter than the rest (a value sits at its right) or longer
 * (the rest are indented). A word longer than a line is cut: there is nowhere better.
 */
function wrapWords(value: string, widthOf: (line: number) => number): string[] {
  const lines: string[] = [];
  let line = '';
  const room = () => Math.max(1, widthOf(lines.length));
  for (const word of value.split(' ').filter((part) => part !== '')) {
    let rest = Array.from(word);
    while (rest.length > room()) {
      if (line !== '') {
        lines.push(line);
        line = '';
        continue;
      }
      lines.push(rest.slice(0, room()).join(''));
      rest = rest.slice(room());
    }
    const tail = rest.join('');
    if (line === '') line = tail;
    else if (length(line) + 1 + rest.length <= room()) line += ` ${tail}`;
    else {
      lines.push(line);
      line = tail;
    }
  }
  if (line !== '' || lines.length === 0) lines.push(line);
  return lines;
}

interface Look {
  bold: boolean;
  size: TicketSize;
  invert: boolean;
}

function lookOf(block: TextBlock | RowBlock): Look {
  return { bold: block.bold ?? false, size: block.size ?? 'normal', invert: block.invert ?? false };
}

const PLAIN: Look = { bold: false, size: 'normal', invert: false };

function composeText(block: TextBlock, columns: number, page: CodePage): ComposedLine[] {
  const look = lookOf(block);
  const width = cellsPerLine(columns, look.size);
  // An inverted line is a black box around its words, with one cell of margin on each side.
  const margin = look.invert ? 1 : 0;
  const out: ComposedLine[] = [];
  for (const paragraph of toPrintable(block.text, page).split('\n')) {
    // Leading spaces are an indent: every line of the wrapped paragraph keeps it.
    const indent =
      block.align === undefined || block.align === 'left' ? leadingSpaces(paragraph) : 0;
    for (const words of wrapWords(paragraph, () => width - indent - 2 * margin)) {
      const line = words === '' ? '' : ' '.repeat(margin) + words + ' '.repeat(margin);
      const free = width - indent - length(line);
      const pad =
        block.align === 'center' ? Math.floor(free / 2) : block.align === 'right' ? free : indent;
      out.push({ pad: line === '' ? 0 : pad, text: line, ...look });
    }
  }
  return out;
}

function leadingSpaces(value: string): number {
  return /^ */.exec(value)?.[0].length ?? 0;
}

function composeRow(block: RowBlock, columns: number, page: CodePage): ComposedLine[] {
  const look = lookOf(block);
  const width = cellsPerLine(columns, look.size);
  const left = toPrintable(block.left, page).replaceAll('\n', ' ');
  const right = toPrintable(block.right, page).replaceAll('\n', ' ').trim();
  const lead = leadingSpaces(left);
  const hang = lead + (block.indent ?? 2);
  if (right === '') {
    return wrapWords(left, (n) => width - (n === 0 ? lead : hang)).map((line, n) => ({
      pad: n === 0 ? lead : hang,
      text: line,
      ...look,
    }));
  }

  // The label keeps at least a third of the line; with less, the value goes below it.
  const room = width - length(right) - 1;
  if (room - lead < Math.ceil(width / 3)) {
    const above = wrapWords(left, (n) => width - (n === 0 ? lead : hang)).map((line, n) => ({
      pad: n === 0 ? lead : hang,
      text: line,
      ...look,
    }));
    const value = Array.from(right).slice(0, width).join('');
    return [...above, { pad: width - length(value), text: value, ...look }];
  }

  const lines = wrapWords(left, (n) => room - (n === 0 ? lead : hang));
  return lines.map((line, n) => {
    const pad = n === 0 ? lead : hang;
    if (n > 0) return { pad, text: line, ...look };
    // One run of text from the label to the value: the gap between them is part of it.
    const gap = width - pad - length(line) - length(right);
    return { pad, text: line + ' '.repeat(gap) + right, ...look };
  });
}

function composeBlock(block: TicketBlock, columns: number, page: CodePage): ComposedLine[] {
  switch (block.type) {
    case 'text':
      return composeText(block, columns, page);
    case 'row':
      return composeRow(block, columns, page);
    case 'rule':
      return [{ pad: 0, text: (block.char ?? '-').repeat(columns), ...PLAIN }];
    case 'qr':
      // ASCII only and short: a symbol of a few dozen modules a phone reads at once.
      if (!/^[\x20-\x7e]+$/.test(block.data) || block.data.length > QR_MAX_CHARS) {
        throw new Error(`A QR block holds 1 to ${String(QR_MAX_CHARS)} ASCII characters.`);
      }
      return [{ pad: 0, text: '', ...PLAIN, qr: block.data }];
    case 'blank':
      return Array.from({ length: block.lines ?? 1 }, () => ({ pad: 0, text: '', ...PLAIN }));
  }
}

/** The mark of a reprint: a line nobody can miss, in white on black. */
function copyMark(label: string): TicketBlock {
  return {
    type: 'text',
    text: label,
    align: 'center',
    bold: true,
    size: 'tall',
    invert: true,
  };
}

export function composeTicket(
  ticket: Ticket,
  profile: Pick<PrinterProfile, 'columns' | 'codePage'>,
): ComposedTicket {
  const blocks =
    ticket.copy === true && ticket.blocks.length > 0
      ? [copyMark(ticket.copyLabel), ...ticket.blocks, copyMark(ticket.copyLabel)]
      : ticket.blocks;
  return {
    columns: profile.columns,
    lines: blocks.flatMap((block) => composeBlock(block, profile.columns, profile.codePage)),
  };
}

/**
 * The ticket as plain text, one string per line: what a test snapshot stores and what a
 * person can read when no printer and no screen preview is at hand. Double-width lines are
 * written with a space between the letters, so they take the room they take on paper.
 */
export function ticketToText(composed: ComposedTicket): string[] {
  return composed.lines.map((line) => {
    // The link is never written into a preview or a snapshot: it is a one-time secret.
    if (line.qr !== undefined) return '[QR]';
    const scale = WIDTH_SCALE[line.size];
    const cells = ' '.repeat(line.pad) + line.text;
    const wide = scale === 1 ? cells : Array.from(cells).join(' ') + (cells === '' ? '' : ' ');
    return wide.trimEnd();
  });
}
