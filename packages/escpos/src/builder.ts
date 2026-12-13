import { type CodePage, encodeText, printedWidth } from './codepage';

/**
 * The paper and code page of the spike's encoder (#138), which the diagnostics screen still
 * uses. Tickets of the POS are laid out and encoded by `compose.ts` and `encode.ts`, with the
 * full `PrinterProfile` of `profile.ts`.
 */
export interface PaperProfile {
  /** Characters per line at normal size: 48 on 80 mm paper, 32 on 58 mm (font A). */
  columns: number;
  /** The code page the text is encoded in. */
  codePage: Exclude<CodePage, 'ascii'>;
  /**
   * The number that selects that code page on this printer (`ESC t n`).
   * Epson and most compatibles: 2 = PC850, 19 = PC858, 16 = Windows-1252. Brands disagree,
   * which is why this is data and not a constant.
   */
  codePageId: number;
}

export const PAPER_80MM: PaperProfile = { columns: 48, codePage: 'cp850', codePageId: 2 };
export const PAPER_58MM: PaperProfile = { columns: 32, codePage: 'cp850', codePageId: 2 };

export type Align = 'left' | 'center' | 'right';
export type Scale = 1 | 2;

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

/** Splits text into lines of at most `width` columns, breaking at spaces when it can. */
export function wrapText(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    // Leading spaces are an indent: every line of the wrapped paragraph keeps it.
    const indent = /^ */.exec(paragraph)?.[0] ?? '';
    const room = Math.max(1, width - indent.length);
    let line = '';
    for (const word of paragraph.split(' ').filter((w) => w !== '')) {
      let rest = Array.from(word);
      // A word longer than the line is cut; there is nowhere better to break it.
      while (rest.length > room) {
        if (line !== '') {
          lines.push(indent + line);
          line = '';
        }
        lines.push(indent + rest.slice(0, room).join(''));
        rest = rest.slice(room);
      }
      const tail = rest.join('');
      if (line === '') line = tail;
      else if (Array.from(line).length + 1 + rest.length <= room) line += ` ${tail}`;
      else {
        lines.push(indent + line);
        line = tail;
      }
    }
    lines.push(line === '' ? '' : indent + line);
  }
  return lines;
}

/**
 * Builds the bytes of one print job.
 *
 * Only commands that Epson, Star (in ESC/POS mode) and the generic 58/80 mm printers all
 * understand are used. No images, no QR, no vendor extensions.
 */
export class EscPosBuilder {
  readonly profile: PaperProfile;
  private readonly chunks: Uint8Array[] = [];
  private widthScale: Scale = 1;

  constructor(profile: PaperProfile = PAPER_80MM) {
    this.profile = profile;
  }

  /** Columns available on a line at the current character width. */
  get columns(): number {
    return Math.floor(this.profile.columns / this.widthScale);
  }

  raw(...bytes: number[]): this {
    this.chunks.push(Uint8Array.from(bytes));
    return this;
  }

  /**
   * Resets the printer and selects the character set. Call it first in every job: a printer
   * keeps the state the previous job (or another app) left behind.
   */
  init(): this {
    this.widthScale = 1;
    return this.raw(ESC, 0x40) // ESC @  reset
      .raw(ESC, 0x52, 0x00) // ESC R 0  international set USA, so # [ ] { } print as typed
      .raw(ESC, 0x74, this.profile.codePageId); // ESC t n  code page
  }

  text(value: string): this {
    this.chunks.push(encodeText(value, this.profile.codePage));
    return this;
  }

  /** Prints the text, wrapped to the current width, and ends the line. */
  line(value = ''): this {
    for (const part of wrapText(value, this.columns)) {
      this.text(part).raw(LF);
    }
    return this;
  }

  bold(on: boolean): this {
    return this.raw(ESC, 0x45, on ? 1 : 0); // ESC E n
  }

  align(value: Align): this {
    return this.raw(ESC, 0x61, value === 'left' ? 0 : value === 'center' ? 1 : 2); // ESC a n
  }

  /** Character size. Double width halves the columns that fit on a line. */
  size(width: Scale, height: Scale): this {
    this.widthScale = width;
    return this.raw(GS, 0x21, ((width - 1) << 4) | (height - 1)); // GS ! n
  }

  /** A full-width separator line. */
  rule(char = '-'): this {
    return this.text(char.repeat(this.columns)).raw(LF);
  }

  /** Left text and right text on the same line, for "label ..... value" rows. */
  row(left: string, right: string): this {
    const page = this.profile.codePage;
    const gap = this.columns - printedWidth(left, page) - printedWidth(right, page);
    if (gap < 1) return this.line(left).align('right').line(right).align('left');
    return this.text(left + ' '.repeat(gap) + right).raw(LF);
  }

  /** Advances the paper `lines` lines. */
  feed(lines = 1): this {
    return this.raw(ESC, 0x64, lines); // ESC d n
  }

  /** Feeds the paper past the cutter and cuts, leaving one point attached (partial cut). */
  cut(): this {
    return this.raw(GS, 0x56, 0x42, 0x00); // GS V 66 0
  }

  /**
   * Opens the cash drawer wired to the printer's drawer port. Pin 2 is the usual one; a
   * second drawer hangs from pin 5. The pulse is 50 ms on, 500 ms off.
   */
  drawerKick(pin: 2 | 5 = 2): this {
    return this.raw(ESC, 0x70, pin === 2 ? 0 : 1, 25, 250); // ESC p m t1 t2 (units of 2 ms)
  }

  build(): Uint8Array {
    const total = this.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}

/** The drawer pulse on its own, for "abrir cajón" without printing anything. */
export function drawerKickBytes(pin: 2 | 5 = 2): Uint8Array {
  return new EscPosBuilder().drawerKick(pin).build();
}
