/**
 * A ticket as a layout: what goes on the paper, with no printer in it.
 *
 * A template (`@tamal/tickets`) turns a document of the contract into a `Ticket`. From that
 * one value come both the bytes for a printer (`composeTicket` + `encodeTicket`) and the
 * on-screen preview (`composeTicket` + the app's `TicketPreview`). It holds no column count
 * and no code page, so the same ticket can be sent to an 80 mm Epson, rerouted to a 58 mm
 * generic printer or shown on a phone, and it is plain JSON, so a print queue can store it.
 */

export type TicketAlign = 'left' | 'center' | 'right';

/** normal: 1 x 1. tall: double height. wide: double width. big: both. */
export type TicketSize = 'normal' | 'tall' | 'wide' | 'big';

export interface TicketStyle {
  bold?: boolean;
  size?: TicketSize;
  /** White on black: the loudest mark a thermal printer has. */
  invert?: boolean;
}

/** One or more lines of text, wrapped at spaces to the paper's width. */
export interface TextBlock extends TicketStyle {
  type: 'text';
  text: string;
  align?: TicketAlign;
}

/**
 * A label on the left and a value on the right of the same line: "2 Taco ........ $56.00".
 * A long label wraps under itself, indented by `indent`, and the value stays on its first
 * line. When the two cannot share a line at all, the value goes below, at the right.
 */
export interface RowBlock extends TicketStyle {
  type: 'row';
  left: string;
  right: string;
  /** Columns the label's continuation lines are indented by. Default 2. */
  indent?: number;
}

/** A line of one character from edge to edge. */
export interface RuleBlock {
  type: 'rule';
  char?: '-' | '=' | '*';
}

export interface BlankBlock {
  type: 'blank';
  lines?: number;
}

/**
 * A QR code, centred, drawn by the printer itself from `data` (ASCII only, at most 200
 * characters, so it stays a small, easy-to-scan symbol). #905: the pre-check's pay link.
 */
export interface QrBlock {
  type: 'qr';
  data: string;
}

export type TicketBlock = TextBlock | RowBlock | RuleBlock | BlankBlock | QrBlock;

/** What the ticket is, for routing (kitchen printers, the receipt printer) and for people. */
export type TicketKind = 'kitchen' | 'bill' | 'receipt' | 'shift_report' | 'test' | 'drawer';

export interface Ticket {
  kind: TicketKind;
  /** A name for people, shown in the list of print jobs: "Comanda Cocina · Mesa 4 · A-0042". */
  title: string;
  blocks: TicketBlock[];
  /** Pulse the cash drawer wired to the printer, before anything is printed. */
  openDrawer?: boolean;
  /** Sound the printer's beeper once the ticket is out. A printer without one ignores it. */
  beep?: boolean;
  /** False for a job that prints nothing (the drawer pulse alone). Default true. */
  cut?: boolean;
  /**
   * True on a reprint: the ticket then starts and ends with `copyLabel`, so a cook does not
   * prepare the same order twice. The print queue sets it; a template never does.
   */
  copy?: boolean;
  /** The words of that mark, from the template's language: "REIMPRESIÓN". */
  copyLabel: string;
}

// ---- small constructors, so a template reads like the ticket it prints ----------------------

export function text(value: string, style: TicketStyle & { align?: TicketAlign } = {}): TextBlock {
  return { type: 'text', text: value, ...style };
}

export function center(value: string, style: TicketStyle = {}): TextBlock {
  return { type: 'text', text: value, align: 'center', ...style };
}

export function row(
  left: string,
  right: string,
  style: TicketStyle & { indent?: number } = {},
): RowBlock {
  return { type: 'row', left, right, ...style };
}

export function rule(char: '-' | '=' | '*' = '-'): RuleBlock {
  return { type: 'rule', char };
}

/** The longest text a QR block holds. */
export const QR_MAX_CHARS = 200;

export function qr(data: string): QrBlock {
  return { type: 'qr', data };
}

export function blank(lines = 1): BlankBlock {
  return { type: 'blank', lines };
}
