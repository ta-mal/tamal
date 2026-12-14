import { describe, expect, it } from 'vitest';
import {
  mergeStatus,
  type PrinterStatus,
  problemOf,
  statusProtocol,
  UNKNOWN_STATUS,
} from './index';

const bytes = (...values: number[]) => Uint8Array.from(values);
const ascii = (value: string) => Array.from(value, (ch) => ch.charCodeAt(0));

/** Asks every question of a protocol and folds the answers, as the driver does. */
function ask(dialect: 'escpos' | 'star', answer: (query: Uint8Array) => Uint8Array): PrinterStatus {
  let status = UNKNOWN_STATUS;
  for (const query of statusProtocol(dialect).queries) {
    const part = query.parse(answer(query.bytes));
    if (part !== null) status = mergeStatus(status, part);
  }
  return status;
}

/** A printer that answers DLE EOT n with the given byte per n. */
const escpos = (replies: Record<number, number>) => (query: Uint8Array) =>
  bytes(replies[query[2] ?? 0] ?? 0x12);

describe('ESC/POS status (DLE EOT)', () => {
  it('asks the four real-time questions', () => {
    expect(statusProtocol('escpos').queries.map((query) => [...query.bytes])).toEqual([
      [0x10, 0x04, 1],
      [0x10, 0x04, 2],
      [0x10, 0x04, 3],
      [0x10, 0x04, 4],
    ]);
  });

  it('reads a printer that is ready', () => {
    const status = ask('escpos', escpos({}));
    expect(status).toEqual({
      online: true,
      coverOpen: false,
      paperOut: false,
      paperLow: false,
      fault: null,
    });
    expect(problemOf(status)).toBeNull();
  });

  it('reads an open cover', () => {
    // n=1: offline (bit 3). n=2: cover open (bit 2).
    const status = ask('escpos', escpos({ 1: 0x1a, 2: 0x16 }));
    expect(status).toMatchObject({ online: false, coverOpen: true });
    expect(problemOf(status)).toBe('cover_open');
  });

  it('reads the end of the paper from the sensor and from the stopped print', () => {
    // n=4: both roll-end bits (5 and 6).
    expect(problemOf(ask('escpos', escpos({ 4: 0x72 })))).toBe('paper_out');
    // n=2: printing stopped for lack of paper (bit 5), with a sensor that still says "paper".
    expect(problemOf(ask('escpos', escpos({ 2: 0x32 })))).toBe('paper_out');
  });

  it('reads a roll that is near its end as a warning, not as a problem', () => {
    const status = ask('escpos', escpos({ 4: 0x1e }));
    expect(status.paperLow).toBe(true);
    expect(problemOf(status)).toBeNull();
  });

  it('reads the cutter and the errors that need a technician', () => {
    expect(ask('escpos', escpos({ 3: 0x1a })).fault).toBe('cutter');
    expect(ask('escpos', escpos({ 3: 0x32 })).fault).toBe('unrecoverable');
    expect(ask('escpos', escpos({ 3: 0x52 })).fault).toBe('overheated');
    expect(problemOf(ask('escpos', escpos({ 3: 0x1a })))).toBe('fault');
  });

  it('says offline when nothing more specific explains it', () => {
    expect(problemOf(ask('escpos', escpos({ 1: 0x1a })))).toBe('offline');
  });

  it('takes bytes that do not have the shape of an answer as no answer', () => {
    const [first] = statusProtocol('escpos').queries;
    expect(first?.parse(bytes())).toBeNull();
    expect(first?.parse(bytes(0x00))).toBeNull();
    expect(first?.parse(bytes(0xff, 0x41))).toBeNull();
  });

  it('finds the answer after the status a Star printer sends on its own when connected', () => {
    const [first] = statusProtocol('escpos').queries;
    // Nine bytes of automatic status, then the answer.
    const greeting = [0x23, 0x86, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
    expect(first?.parse(bytes(...greeting, 0x1a))).toEqual({ online: false });
  });

  it('reads an answer wrapped by a Star network interface', () => {
    const queries = statusProtocol('escpos').queries;
    // <automatic status> <length> "51" "02" ":" "B" 0x0001 <status> ";"
    const wrapped = (n: number, status: number) =>
      bytes(
        0x23,
        0x86,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0x00,
        0x0a,
        ...ascii(`510${n}:B`),
        0x00,
        0x01,
        status,
        0x3b,
      );
    expect(queries[1]?.parse(wrapped(2, 0x16))).toEqual({ coverOpen: true });
    // The ":" of the wrapper has the shape of an answer itself: it must not be read as one.
    expect(queries[1]?.parse(wrapped(2, 0x12))).toEqual({ coverOpen: false });
    // The answer to another question is not this one's.
    expect(queries[1]?.parse(wrapped(4, 0x72))).toBeNull();
  });
});

describe('ESC/POS confirmation (GS r 1)', () => {
  const mark = statusProtocol('escpos').completion(7);

  it('ends the job with GS r 1', () => {
    expect([...mark.bytes]).toEqual([0x1d, 0x72, 0x01]);
  });

  it('is confirmed by one byte with bits 7 and 4 clear', () => {
    expect(mark.confirms(bytes(0x00))).toBe(true);
    expect(mark.confirms(bytes(0x03))).toBe(true); // paper near its end: still an answer
  });

  it('is not confirmed by silence, by a real-time byte or by an automatic status', () => {
    expect(mark.confirms(bytes())).toBe(false);
    expect(mark.confirms(bytes(0x12))).toBe(false);
    // Four bytes of automatic status: the last three look like an answer and are not.
    expect(mark.confirms(bytes(0x14, 0x00, 0x00, 0x0f))).toBe(false);
    expect(mark.confirms(bytes(0x14, 0x00, 0x00, 0x0f, 0x00))).toBe(true);
  });

  it('is confirmed by the wrapped answer of a Star network interface', () => {
    const wrapped = bytes(
      0x23,
      0x86,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0x00,
      0x08,
      ...ascii('6201:B'),
      0,
      1,
      0x00,
      0x3b,
    );
    expect(mark.confirms(wrapped)).toBe(true);
    const other = bytes(
      0x23,
      0x86,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0x00,
      0x0a,
      ...ascii('5101:B'),
      0,
      1,
      0x12,
      0x3b,
    );
    expect(mark.confirms(other)).toBe(false);
  });
});

describe('Star Line Mode status (ESC ACK SOH)', () => {
  /** A nine-byte automatic status with the given status bytes. */
  const asb = (printer = 0, error = 0, sensors = 0) =>
    bytes(0x23, 0x86, printer, error, 0x00, sensors, 0x00, 0x00, 0x00);

  it('asks with ESC ACK SOH', () => {
    expect(statusProtocol('star').queries.map((query) => [...query.bytes])).toEqual([
      [0x1b, 0x06, 0x01],
    ]);
  });

  it('reads a printer that is ready', () => {
    const status = ask('star', () => asb());
    expect(status).toEqual({
      online: true,
      coverOpen: false,
      paperOut: false,
      paperLow: false,
      fault: null,
    });
  });

  it('reads cover, paper and errors from their bytes', () => {
    expect(problemOf(ask('star', () => asb(0x28)))).toBe('cover_open'); // offline + cover open
    expect(problemOf(ask('star', () => asb(0x08, 0, 0x08)))).toBe('paper_out');
    expect(ask('star', () => asb(0, 0, 0x04)).paperLow).toBe(true);
    expect(ask('star', () => asb(0x08, 0x08)).fault).toBe('cutter');
    expect(ask('star', () => asb(0x08, 0x20)).fault).toBe('unrecoverable');
    expect(ask('star', () => asb(0x08, 0x40)).fault).toBe('overheated');
  });

  it('reads the seven-byte status of older models and the length a network interface adds', () => {
    const seven = bytes(0x0f, 0x02, 0x20, 0x00, 0x00, 0x00, 0x00);
    expect(ask('star', () => seven).coverOpen).toBe(true);
    const withLength = bytes(...asb(0x20), 0x00, 0x00);
    expect(ask('star', () => withLength).coverOpen).toBe(true);
  });

  it('takes a short or shapeless answer as no answer', () => {
    const [query] = statusProtocol('star').queries;
    expect(query?.parse(bytes())).toBeNull();
    expect(query?.parse(bytes(0x23, 0x86, 0x00))).toBeNull();
    expect(query?.parse(bytes(0x12))).toBeNull();
  });
});

describe('Star Line Mode confirmation (ESC GS ETX)', () => {
  it('ends the job with ESC GS ETX 1 and two bytes of its own', () => {
    const mark = statusProtocol('star').completion(0);
    expect([...mark.bytes]).toEqual([0x1b, 0x1d, 0x03, 0x01, 0x21, 0x21]);
    expect([...statusProtocol('star').completion(95).bytes].slice(4)).toEqual([0x22, 0x22]);
  });

  it('is confirmed only by its own echo, wrapped or not', () => {
    const mark = statusProtocol('star').completion(200);
    const echo = [...mark.bytes, 0x05, 0x00];
    expect(mark.confirms(bytes(...echo))).toBe(true);
    expect(
      mark.confirms(
        bytes(0x23, 0x86, 0, 0, 0, 0, 0, 0, 0, 0x00, 0x0f, ...ascii('20:B'), 0, 8, ...echo, 0x3b),
      ),
    ).toBe(true);
    expect(mark.confirms(bytes(...echo.slice(0, 5)))).toBe(false);
    // The echo of another job's mark.
    const earlier = [...statusProtocol('star').completion(199).bytes, 0x04, 0x00];
    expect(mark.confirms(bytes(...earlier))).toBe(false);
  });
});

describe('mergeStatus', () => {
  it('keeps a problem one answer reported when a later answer does not see it', () => {
    const stopped = mergeStatus(UNKNOWN_STATUS, { paperOut: true });
    expect(mergeStatus(stopped, { paperOut: false, paperLow: false }).paperOut).toBe(true);
  });
});
