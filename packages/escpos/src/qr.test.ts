import { describe, expect, it } from 'vitest';
import {
  center,
  composeTicket,
  encodeTicket,
  qr,
  resolveProfile,
  type Ticket,
  ticketToText,
} from './index';

const URL = 'https://tamal.app/p#q2sVb0mEYp9xK3TzA1cHfQ';
const ticket = (blocks: Ticket['blocks']): Ticket => ({
  kind: 'bill',
  title: 'Cuenta',
  blocks,
  copyLabel: 'REIMPRESIÓN',
});
const EPSON = resolveProfile({ model: 'epson', paper: 80 });
const STAR = resolveProfile({ model: 'star-line', paper: 80 });

/** Where `needle` first sits in `bytes`, or -1. */
function find(bytes: Uint8Array, needle: readonly number[]): number {
  for (let i = 0; i + needle.length <= bytes.length; i += 1) {
    if (needle.every((value, offset) => bytes[i + offset] === value)) return i;
  }
  return -1;
}
const ascii = (text: string): number[] => Array.from(text, (c) => c.charCodeAt(0));

describe('a QR block', () => {
  it('is one line of the layout, and the preview never holds the link', () => {
    const composed = composeTicket(ticket([center('Hola'), qr(URL)]), EPSON);
    expect(composed.lines).toHaveLength(2);
    expect(composed.lines[1]?.qr).toBe(URL);
    expect(ticketToText(composed)).toEqual([`${' '.repeat(19)}Hola`, '[QR]']);
  });

  it('is the printer’s own QR on ESC/POS: model 2, size, level, the text, print, centred', () => {
    const bytes = encodeTicket(ticket([qr(URL)]), EPSON);
    const store = [0x1d, 0x28, 0x6b, URL.length + 3, 0x00, 0x31, 0x50, 0x30, ...ascii(URL)];
    const at = find(bytes, store);
    expect(at).toBeGreaterThan(0);
    expect(find(bytes, [0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00])).toBeGreaterThan(0);
    expect(find(bytes, [0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x06])).toBeGreaterThan(0);
    expect(find(bytes, [0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31])).toBeGreaterThan(0);
    const printAt = find(bytes, [0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]);
    expect(printAt).toBeGreaterThan(at);
    expect(find(bytes, [0x1b, 0x61, 0x01])).toBeGreaterThan(0); // centred first
    expect(find(bytes, [0x1b, 0x61, 0x00])).toBeGreaterThan(printAt); // then back to the left
  });

  it('is Star Line Mode’s QR on a Star in its own mode', () => {
    const bytes = encodeTicket(ticket([qr(URL)]), STAR);
    const store = [0x1b, 0x1d, 0x79, 0x44, 0x31, 0x00, URL.length, 0x00, ...ascii(URL)];
    expect(find(bytes, store)).toBeGreaterThan(0);
    expect(find(bytes, [0x1b, 0x1d, 0x79, 0x50])).toBeGreaterThan(0); // ESC GS y P
    expect(find(bytes, [0x1b, 0x1d, 0x61, 0x01])).toBeGreaterThan(0);
  });

  it('prints no QR for text it cannot hold, and stays out of a ticket with none', () => {
    expect(() => encodeTicket(ticket([qr('é'.repeat(3))]), EPSON)).toThrow(/ASCII/);
    const plain = encodeTicket(ticket([center('Hola')]), EPSON);
    expect(find(plain, [0x1d, 0x28, 0x6b])).toBe(-1);
  });
});
