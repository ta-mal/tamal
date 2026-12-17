import { encodeText } from './codepage';
import { type ComposedTicket, composeTicket } from './compose';
import type { PrinterProfile } from './profile';
import type { Ticket, TicketSize } from './ticket';

/**
 * Turns a laid-out ticket into the bytes one printer understands.
 *
 * Only text commands are used, and the printer's own QR (#905): no images, no page mode. Lines arrive already wrapped
 * and padded (`compose.ts`), so the printer is never asked to align or wrap anything, and a
 * line is the same on paper as in the preview.
 *
 * Each command is named with the page of the maker's document it was checked against on
 * 2026-12-01 (the documents, and what could not be opened that day, are in `profile.ts`).
 */

const ESC = 0x1b;
const GS = 0x1d;
const FS = 0x1c;
const LF = 0x0a;
const BEL = 0x07;
const SUB = 0x1a;

interface Commands {
  /** Reset, character set, code page. First in every job: a printer keeps the state of the last one. */
  init(profile: PrinterProfile): number[];
  bold(on: boolean): number[];
  size(size: TicketSize): number[];
  invert(on: boolean): number[];
  feed(lines: number): number[];
  /** Feeds the paper past the cutter and cuts. */
  cut(mode: 'partial' | 'full'): number[];
  drawer(pin: 2 | 5): number[];
  /** A QR code of ASCII `data`, centred, drawn by the printer; the alignment goes back to left. */
  qr(data: string): number[];
  beep(kind: Exclude<PrinterProfile['beep'], 'none'>): number[];
}

const HEIGHT: Readonly<Record<TicketSize, 0 | 1>> = { normal: 0, tall: 1, wide: 0, big: 1 };
const WIDTH: Readonly<Record<TicketSize, 0 | 1>> = { normal: 0, tall: 0, wide: 1, big: 1 };

/** A QR module is 6 dots: a 40-character link fits 58 mm paper (360 dots) and reads at arm's length. */
const QR_MODULE = 6;
const ascii = (text: string): number[] => Array.from(text, (c) => c.charCodeAt(0));

/** The drawer pulse: 50 ms on, 500 ms off, in the command's units of 2 ms. */
const DRAWER_ON = 25;
const DRAWER_OFF = 250;

/**
 * ESC/POS: Epson's command set, which Star's ESC/POS mode and the generic printers copy.
 * [STAR-ESCPOS] pages 56 (ESC @), 63 (ESC R), 76 (ESC t), 58 (ESC E), 86 (GS !), 128 (GS B),
 * 74 (ESC d), 141-142 (GS V), 75 (ESC p), 165 (FS .), 216 (ESC GS BEL); the same commands
 * in [EPSON-REF] are esc_atsign, esc_cr, esc_lt, esc_ce, gs_exclamation, gs_cb, esc_ld,
 * gs_cv and esc_lp.
 */
const ESCPOS: Commands = {
  init: (profile) => [
    ESC,
    0x40, // ESC @    initialize
    ESC,
    0x52,
    0x00, // ESC R 0  international set USA, so # [ ] { } print as typed
    // FS .  leave the two-byte character mode. Without it a printer made for the Chinese
    // market prints two accented letters as one Chinese character. Generic profile only.
    ...(profile.cancelKanji ? [FS, 0x2e] : []),
    ...(profile.codePageId === null ? [] : [ESC, 0x74, profile.codePageId]), // ESC t n
  ],
  bold: (on) => [ESC, 0x45, on ? 1 : 0], // ESC E n
  size: (size) => [GS, 0x21, (WIDTH[size] << 4) | HEIGHT[size]], // GS ! n
  invert: (on) => [GS, 0x42, on ? 1 : 0], // GS B n   white on black
  feed: (lines) => [ESC, 0x64, lines], // ESC d n
  // GS V m n, function B: feed to the cutting position plus n, then cut. 65 full, 66 partial.
  cut: (mode) => [GS, 0x56, mode === 'full' ? 65 : 66, 0],
  drawer: (pin) => [ESC, 0x70, pin === 2 ? 0 : 1, DRAWER_ON, DRAWER_OFF], // ESC p m t1 t2
  // The native QR functions (GS ( k, cn 49): model 2 (fn 165), module size (fn 167), error
  // correction M (fn 169), store the data (fn 180), print the stored symbol (fn 181), with
  // ESC a 1 centring before and ESC a 0 after. Epson's reference (gs_lparen_k_...) and Star's
  // ESC/POS mode document the same bytes; hardware check H5 prints one and a phone reads it.
  qr: (data) => {
    const size = data.length + 3;
    return [
      ESC,
      0x61,
      1, // ESC a 1   centre
      GS,
      0x28,
      0x6b,
      0x04,
      0x00,
      0x31,
      0x41,
      0x32,
      0x00, // model 2
      GS,
      0x28,
      0x6b,
      0x03,
      0x00,
      0x31,
      0x43,
      QR_MODULE, // module size
      GS,
      0x28,
      0x6b,
      0x03,
      0x00,
      0x31,
      0x45,
      0x31, // error correction M
      GS,
      0x28,
      0x6b,
      size & 0xff,
      size >> 8,
      0x31,
      0x50,
      0x30,
      ...ascii(data), // store
      GS,
      0x28,
      0x6b,
      0x03,
      0x00,
      0x31,
      0x51,
      0x30, // print
      ESC,
      0x61,
      0, // ESC a 0   left again
    ];
  },
  beep: (kind) => {
    switch (kind) {
      // The buzzer of an Epson TM printer (built in, or the optional OT-BZ20) sounds with the
      // drawer kick pulse [EPSON-TRG, "Setting the Internal Buzzer"]. Two short pulses.
      case 'drawer-pulse':
        return [ESC, 0x70, 0, 50, 100, ESC, 0x70, 0, 50, 100];
      // ESC GS BEL m t1 t2: Star's own buzzer command, also in its ESC/POS mode. Terminal 1,
      // 200 ms on, 200 ms off (units of 20 ms).
      case 'star-buzzer':
        return [ESC, GS, BEL, 1, 10, 10];
      // ESC B n t: beep n times, t x 50 ms each. UNVERIFIED against a maker's reference: it
      // is in the manuals of the low-cost kitchen printers and in neither Epson's nor Star's.
      // Opt-in per printer, and the test print rings it (hardware check H5).
      case 'esc-b':
        return [ESC, 0x42, 3, 2];
    }
  },
};

/**
 * Star Line Mode, which StarPRNT extends: what a Star printer speaks out of the box.
 * [STAR-LINE] pages 3-8 (ESC R), 3-4 (ESC GS t), 3-13 (ESC i), 3-17 (ESC E, ESC F),
 * 3-19 (ESC 4, ESC 5), 3-21 (ESC a), 3-46 (ESC d), 3-47 and 3-48 (BEL, SUB), 3-49 (ESC GS BEL).
 */
const STAR: Commands = {
  init: (profile) => [
    ESC,
    0x40, // ESC @    initialize
    ESC,
    0x52,
    0x00, // ESC R 0  international set USA
    ...(profile.codePageId === null ? [] : [ESC, GS, 0x74, profile.codePageId]), // ESC GS t n
  ],
  bold: (on) => [ESC, on ? 0x45 : 0x46], // ESC E on, ESC F off
  size: (size) => [ESC, 0x69, HEIGHT[size], WIDTH[size]], // ESC i n1 n2   height, width
  invert: (on) => [ESC, on ? 0x34 : 0x35], // ESC 4 on, ESC 5 off
  feed: (lines) => [ESC, 0x61, lines], // ESC a n
  cut: (mode) => [ESC, 0x64, mode === 'full' ? 2 : 3], // ESC d n   feed to the cutter, then cut
  // BEL drives external device 1 (the drawer on pin 2), SUB device 2, with the 200 ms default pulse.
  drawer: (pin) => [pin === 2 ? BEL : SUB],
  // Star Line Mode's QR: ESC GS y S 0 n (model 2), S 1 n (error correction, 1 = M), S 2 n (cell
  // size), D 1 0 nL nH data (store), P (print), ESC GS a n (position, 1 = centre).
  // UNVERIFIED against Star's document on the day (the manual could not be opened): the
  // test print of hardware check H5 must print a QR a phone reads before this is trusted.
  qr: (data) => [
    ESC,
    GS,
    0x61,
    1, // ESC GS a 1   centre
    ESC,
    GS,
    0x79,
    0x53,
    0x30,
    2, // model 2
    ESC,
    GS,
    0x79,
    0x53,
    0x31,
    1, // error correction M
    ESC,
    GS,
    0x79,
    0x53,
    0x32,
    QR_MODULE, // cell size
    ESC,
    GS,
    0x79,
    0x44,
    0x31,
    0x00,
    data.length & 0xff,
    data.length >> 8,
    ...ascii(data),
    ESC,
    GS,
    0x79,
    0x50, // print
    ESC,
    GS,
    0x61,
    0, // ESC GS a 0   left again
  ],
  beep: (kind) => (kind === 'drawer-pulse' ? [BEL] : [ESC, GS, BEL, 1, 10, 10]),
};

const COMMANDS: Readonly<Record<PrinterProfile['dialect'], Commands>> = {
  escpos: ESCPOS,
  star: STAR,
};

/** What the end of a job does, from the ticket and the printer's settings. */
export interface JobOptions {
  openDrawer?: boolean;
  beep?: boolean;
  /** False for a job with nothing to cut (the drawer pulse alone). */
  cut?: boolean;
}

/** Lines of blank paper pushed out when there is no cutter, so the text clears the tear bar. */
const TEAR_FEED = 4;

export function encodeComposed(
  composed: ComposedTicket,
  profile: PrinterProfile,
  options: JobOptions = {},
): Uint8Array {
  const commands = COMMANDS[profile.dialect];
  const out: number[] = [...commands.init(profile)];
  if (options.openDrawer === true) out.push(...commands.drawer(profile.drawerPin));

  // The printer's state after `init`: plain text. A command is sent only when a line differs.
  let bold = false;
  let size: TicketSize = 'normal';
  for (const line of composed.lines) {
    if (line.qr !== undefined) {
      out.push(...commands.qr(line.qr), LF);
      continue;
    }
    if (line.size !== size) {
      out.push(...commands.size(line.size));
      size = line.size;
    }
    if (line.bold !== bold) {
      out.push(...commands.bold(line.bold));
      bold = line.bold;
    }
    if (line.text !== '') {
      out.push(...Array.from({ length: line.pad }, () => 0x20));
      // Inversion wraps the words only, so a mark is a black box and not a black stripe.
      if (line.invert) out.push(...commands.invert(true));
      out.push(...encodeText(line.text, profile.codePage));
      if (line.invert) out.push(...commands.invert(false));
    }
    out.push(LF);
  }
  if (size !== 'normal') out.push(...commands.size('normal'));
  if (bold) out.push(...commands.bold(false));

  if (options.cut !== false && composed.lines.length > 0) {
    out.push(...(profile.cut === 'none' ? commands.feed(TEAR_FEED) : commands.cut(profile.cut)));
  }
  if (options.beep === true && profile.beep !== 'none') out.push(...commands.beep(profile.beep));
  return Uint8Array.from(out);
}

/** A ticket to the bytes of one printer: layout, then encoding. */
export function encodeTicket(ticket: Ticket, profile: PrinterProfile): Uint8Array {
  return encodeComposed(composeTicket(ticket, profile), profile, {
    ...(ticket.openDrawer === undefined ? {} : { openDrawer: ticket.openDrawer }),
    ...(ticket.beep === undefined ? {} : { beep: ticket.beep }),
    ...(ticket.cut === undefined ? {} : { cut: ticket.cut }),
  });
}

/** How many lines of paper a job moves: the driver waits for the printer in proportion. */
export function countLines(job: Uint8Array): number {
  let lines = 0;
  for (const byte of job) if (byte === LF) lines += 1;
  return lines;
}
