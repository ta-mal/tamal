import type { Dialect } from './profile';

/**
 * Asking a printer how it is, and whether it finished a job.
 *
 * A network printer accepts bytes even with no paper in it, so "the bytes left" proves
 * nothing. Two things make printing trustworthy, and both are answers the printer sends back
 * on the same connection:
 *
 * 1. Its state, asked before a job (do not print into a printer with its cover open) and
 *    after a job that did not confirm (why not?).
 * 2. A confirmation at the end: a command placed after the last line that the printer only
 *    answers once it has worked through everything before it.
 *
 * Not every printer answers. One that stays silent is not an error: the job is then "sent",
 * not "printed", and the app says so.
 *
 * Checked on 2026-12-01 against the makers' documents listed in `profile.ts`:
 * - ESC/POS: `DLE EOT n` (real time, one byte `0xx1xx10`) and `GS r n` (in order with the
 *   print data, one byte `0xx0xxxx`). [STAR-ESCPOS] pages 38 and 157 and appendix 2 (6-2-1
 *   "Identifying Transmission Status", 6-2-3 "DLE EOT Status"); in [EPSON-REF] they are the
 *   pages dle_eot and gs_lr.
 * - Star Line Mode: `ESC ACK SOH` answers the automatic status (7 bytes or more), and
 *   `ESC GS ETX 1 n1 n2` waits until printing has ended and then echoes itself back with a
 *   counter. [STAR-LINE] pages 3-55, 3-58 and appendix 2 (5.2.3).
 * - A Star printer on Ethernet or Wi-Fi may wrap each answer as
 *   `<automatic status> <length> <type> ":" "B" <length> <answer> ";"`. [STAR-ESCPOS] 6-2-5,
 *   [STAR-LINE] 5.2.4. The parsers below accept both the bare and the wrapped form.
 */

export type PrinterFault = 'cutter' | 'unrecoverable' | 'overheated' | 'other';

/** What a printer said about itself. A field it did not report is null. */
export interface PrinterStatus {
  /** False when the printer is not accepting print data (cover open, no paper, FEED held, error). */
  online: boolean | null;
  coverOpen: boolean | null;
  paperOut: boolean | null;
  /** The roll is near its end. Needs a sensor many printers do not have. */
  paperLow: boolean | null;
  fault: PrinterFault | null;
}

export const UNKNOWN_STATUS: PrinterStatus = {
  online: null,
  coverOpen: null,
  paperOut: null,
  paperLow: null,
  fault: null,
};

/** The reason a printer cannot print right now, most useful first, or null when it can. */
export type StatusProblem = 'paper_out' | 'cover_open' | 'fault' | 'offline';

export function problemOf(status: PrinterStatus): StatusProblem | null {
  if (status.paperOut === true) return 'paper_out';
  if (status.coverOpen === true) return 'cover_open';
  if (status.fault !== null) return 'fault';
  if (status.online === false) return 'offline';
  return null;
}

/** One question to the printer. Sent alone; its answer is read before anything else is sent. */
export interface StatusQuery {
  bytes: Uint8Array;
  /** What the answer says, or null when the bytes are not an answer to this question. */
  parse(reply: Uint8Array): Partial<PrinterStatus> | null;
}

/** The command that closes a job, and how to recognise its answer. */
export interface CompletionMark {
  bytes: Uint8Array;
  /** True when the bytes received so far hold the printer's confirmation. */
  confirms(received: Uint8Array): boolean;
}

export interface StatusProtocol {
  queries: readonly StatusQuery[];
  completion(nonce: number): CompletionMark;
}

const bit = (byte: number, n: number): boolean => ((byte >> n) & 1) === 1;

// ---- the wrapper a Star network interface puts around an answer ----------------------------

interface Frame {
  /** The four bytes before the ":" as text: the status type, and the command's parameter. */
  header: string;
  payload: Uint8Array;
}

/** Every `":" "B" <length> <payload> ";"` group in the bytes. */
function starFrames(reply: Uint8Array): Frame[] {
  const frames: Frame[] = [];
  for (let i = 0; i + 4 < reply.length; i++) {
    if (reply[i] !== 0x3a || reply[i + 1] !== 0x42) continue;
    const a = reply[i + 2] ?? 0;
    const b = reply[i + 3] ?? 0;
    // Two bytes of length. The references do not say which comes first, and every answer
    // read here is far shorter than 256 bytes, so one of the two is zero.
    const size = a === 0 ? b : b === 0 ? a : (a << 8) | b;
    const end = i + 4 + size;
    if (size === 0 || end >= reply.length || reply[end] !== 0x3b) continue;
    frames.push({
      header: String.fromCharCode(...reply.slice(Math.max(0, i - 4), i)),
      payload: reply.slice(i + 4, end),
    });
    i = end;
  }
  return frames;
}

// ---- ESC/POS -------------------------------------------------------------------------------

const DLE = 0x10;
const EOT = 0x04;

/** `0xx1xx10`: the shape of every answer to DLE EOT. */
const isRealtimeByte = (byte: number): boolean => (byte & 0x93) === 0x12;

/** The answer to `DLE EOT n` in the bytes: wrapped by a Star interface, or the bare byte. */
function realtimeAnswer(reply: Uint8Array, n: number): number | null {
  const frames = starFrames(reply);
  if (frames.length > 0) {
    // Type "51" to "59" is an ESC/POS real-time status; the parameter follows as "0n".
    const frame = frames.find(({ header }) => header.startsWith('5') && header.endsWith(String(n)));
    const byte = frame?.payload[0];
    return byte !== undefined && isRealtimeByte(byte) ? byte : null;
  }
  // The bare form is one byte. It is looked for from the end: a Star printer greets a new
  // connection with its automatic status, whose bytes never have this shape.
  return reply.findLast(isRealtimeByte) ?? null;
}

function realtimeQuery(
  n: 1 | 2 | 3 | 4,
  read: (byte: number) => Partial<PrinterStatus>,
): StatusQuery {
  return {
    bytes: Uint8Array.of(DLE, EOT, n),
    parse(reply) {
      const byte = realtimeAnswer(reply, n);
      return byte === null ? null : read(byte);
    },
  };
}

const ESCPOS_QUERIES: readonly StatusQuery[] = [
  // n = 1, printer status. Bit 3: offline.
  realtimeQuery(1, (b) => ({ online: !bit(b, 3) })),
  // n = 2, offline cause. Bit 2: cover open. Bit 5: printing stopped for lack of paper.
  realtimeQuery(2, (b) => ({ coverOpen: bit(b, 2), ...(bit(b, 5) ? { paperOut: true } : {}) })),
  // n = 3, error cause. Bit 3: cutter. Bit 5: unrecoverable. Bit 6: recovers by itself (heat).
  realtimeQuery(3, (b) => ({
    fault: bit(b, 3) ? 'cutter' : bit(b, 5) ? 'unrecoverable' : bit(b, 6) ? 'overheated' : null,
  })),
  // n = 4, paper sensors. Bits 5 and 6: roll end. Bits 2 and 3: roll near its end.
  realtimeQuery(4, (b) => ({ paperOut: (b & 0x60) !== 0, paperLow: (b & 0x0c) !== 0 })),
];

/**
 * `GS r 1` after the last line. The printer works through its buffer in order, so its
 * answer (one byte, bits 7 and 4 clear) means everything before it was processed.
 */
function escposCompletion(): CompletionMark {
  return {
    bytes: Uint8Array.of(0x1d, 0x72, 0x01),
    confirms(received) {
      const frames = starFrames(received);
      // Type "62" is the answer to GS r on a Star network interface.
      if (frames.length > 0) return frames.some(({ header }) => header.includes('62'));
      for (let i = 0; i < received.length; i++) {
        const byte = received[i] ?? 0xff;
        // An automatic status (when someone enabled it on the printer) is four bytes that
        // start with `0xx1xx00`: not an answer, and its other three bytes look like one.
        if ((byte & 0x93) === 0x10) {
          i += 3;
          continue;
        }
        // XON and XOFF and a stray real-time byte have bit 4 set: not this answer either.
        if ((byte & 0x90) === 0x00) return true;
      }
      return false;
    },
  };
}

// ---- Star Line Mode ------------------------------------------------------------------------

/**
 * The automatic status in the bytes: a first byte with bit 0 set and bits 4 and 7 clear that
 * says how long the group is (7 to 15), then a version byte, then the status bytes.
 */
function starAsb(reply: Uint8Array): Uint8Array | null {
  for (let i = 0; i < reply.length; i++) {
    const head = reply[i] ?? 0;
    if ((head & 0x91) !== 0x01) continue;
    const count = ((head & 0x20) >> 2) | ((head & 0x0e) >> 1);
    if (count < 7 || i + count > reply.length) continue;
    return reply.slice(i, i + count);
  }
  return null;
}

const STAR_QUERIES: readonly StatusQuery[] = [
  {
    bytes: Uint8Array.of(0x1b, 0x06, 0x01), // ESC ACK SOH
    parse(reply) {
      const asb = starAsb(reply);
      if (asb === null) return null;
      const [, , printer = 0, error = 0, , sensors = 0] = asb;
      return {
        online: !bit(printer, 3),
        coverOpen: bit(printer, 5),
        fault: bit(error, 3)
          ? 'cutter'
          : bit(error, 5)
            ? 'unrecoverable'
            : bit(error, 6)
              ? 'overheated'
              : bit(error, 2)
                ? 'other'
                : null,
        paperOut: bit(sensors, 3),
        paperLow: bit(sensors, 2),
      };
    },
  },
];

/**
 * `ESC GS ETX 1 n1 n2`: print what is buffered, wait until the motor stops, then answer with
 * the same six bytes, a counter and NUL. `n1 n2` are ours, so the answer cannot be confused
 * with the one of an earlier job.
 */
function starCompletion(nonce: number): CompletionMark {
  // Printable ASCII only: a parameter that looks like a control code helps nobody.
  const n1 = 0x21 + (nonce % 94);
  const n2 = 0x21 + (Math.floor(nonce / 94) % 94);
  const echo = [0x1b, 0x1d, 0x03, 0x01, n1, n2];
  return {
    bytes: Uint8Array.from(echo),
    confirms(received) {
      outer: for (let i = 0; i + echo.length <= received.length; i++) {
        for (const [j, byte] of echo.entries()) {
          if (received[i + j] !== byte) continue outer;
        }
        return true;
      }
      return false;
    },
  };
}

const PROTOCOLS: Readonly<Record<Dialect, StatusProtocol>> = {
  escpos: { queries: ESCPOS_QUERIES, completion: escposCompletion },
  star: { queries: STAR_QUERIES, completion: starCompletion },
};

export function statusProtocol(dialect: Dialect): StatusProtocol {
  return PROTOCOLS[dialect];
}

/** Folds the answers of several queries into one status. A later answer adds, never erases a problem. */
export function mergeStatus(base: PrinterStatus, part: Partial<PrinterStatus>): PrinterStatus {
  return {
    online: part.online ?? base.online,
    coverOpen: part.coverOpen ?? base.coverOpen,
    paperOut: base.paperOut === true ? true : (part.paperOut ?? base.paperOut),
    paperLow: part.paperLow ?? base.paperLow,
    fault: part.fault === undefined ? base.fault : (part.fault ?? base.fault),
  };
}
