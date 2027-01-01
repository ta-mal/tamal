import type {
  CashMovement,
  Check,
  LineModifier,
  Order,
  OrderEvent,
  OrderLine,
  Payment,
  Shift,
  ShiftClose,
  ShiftReceived,
} from '@tamal/api-client';

/**
 * #912: no card number and no CLABE stays in a text this tablet keeps. This is the tablet's copy
 * of `tamal_pos_core.references.redact_note` (the server's rule for free text): a group of whole
 * neighbouring digit words that is a Luhn card number (13 to 19 digits) or a CLABE (18 digits,
 * check digit) has all its digits but the last four turned into `*`, the text keeps its length,
 * and nothing else changes. Both sides read the same vectors
 * (`packages/pos-core/tests/vectors/note_redaction.json`).
 *
 * Not touched on purpose: the note of a discount. A manager's proof of a discount signs the
 * words they saw (`pin.discount_authorization_message`), so a masked note would no longer match it; the server
 * masks it when it arrives (#867).
 *
 * Nothing here logs or throws: the raw text never leaves the call.
 */

const MASK = '*';
const KEEP = 4;
const NUMBER_MIN = 13;
const NUMBER_MAX = 19;

interface Char {
  char: string;
  /** Where it came from in the text as sent, counted in code points (as the server does). */
  at: number;
}

const isDecimal = (c: string): boolean => /^\p{Nd}$/u.test(c);
const isAlnum = (c: string): boolean => /^[\p{L}\p{N}]$/u.test(c);

/** The value of a decimal digit of any script (digits come in blocks of ten). */
function digitValue(c: string): number {
  const code = c.codePointAt(0) ?? 0;
  let first = code;
  while (isDecimal(String.fromCodePoint(first - 1))) first -= 1;
  return (code - first) % 10;
}

function folded(text: string): Char[] {
  const out: Char[] = [];
  Array.from(text).forEach((original, at) => {
    for (const char of original.normalize('NFKC')) out.push({ char, at });
  });
  return out;
}

function luhn(digits: readonly number[]): boolean {
  let total = 0;
  let doubled = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits[i] ?? 0;
    if (doubled) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
    doubled = !doubled;
  }
  return total % 10 === 0;
}

function clabe(digits: readonly number[]): boolean {
  if (digits.length !== 18) return false;
  const weights = [3, 7, 1];
  let total = 0;
  for (let i = 0; i < 17; i++) total += ((digits[i] ?? 0) * (weights[i % 3] ?? 0)) % 10;
  return (10 - (total % 10)) % 10 === digits[17];
}

function words(chars: readonly Char[]): Char[][] {
  const out: Char[][] = [];
  let current: Char[] = [];
  for (const c of chars) {
    if (isAlnum(c.char)) current.push(c);
    else if (current.length > 0) {
      out.push(current);
      current = [];
    }
  }
  if (current.length > 0) out.push(current);
  return out;
}

/** Neighbouring words made only of digits, one list of words per run. */
function digitRuns(chars: readonly Char[]): Char[][][] {
  const runs: Char[][][] = [];
  let run: Char[][] = [];
  for (const word of words(chars)) {
    if (word.every((c) => isDecimal(c.char))) run.push(word);
    else if (run.length > 0) {
      runs.push(run);
      run = [];
    }
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

function positionsToMask(text: string): Set<number> {
  const masked = new Set<number>();
  for (const run of digitRuns(folded(text))) {
    for (let start = 0; start < run.length; start++) {
      let window: Char[] = [];
      for (let end = start; end < run.length; end++) {
        window = window.concat(run[end] ?? []);
        if (window.length > NUMBER_MAX) break;
        const digits = window.map((c) => digitValue(c.char));
        if (window.length >= NUMBER_MIN && (luhn(digits) || clabe(digits))) {
          for (const c of window.slice(0, Math.max(window.length - KEEP, 0))) masked.add(c.at);
        }
      }
    }
  }
  return masked;
}

/** The text with the card numbers and CLABEs in it masked; masking twice changes nothing more. */
export function redactNote(text: string): string {
  let current = text;
  for (;;) {
    const at = positionsToMask(current);
    if (at.size === 0) return current;
    // Each pass only turns characters into `*`, so it ends.
    current = Array.from(current)
      .map((c, i) => (at.has(i) ? MASK : c))
      .join('');
  }
}

const CANONICAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MOMENT =
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,9})?)?(Z|[+-][0-9]{2}:[0-9]{2})?$/i;

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** An ISO moment whose date and clock exist (#939; the server's `_real_moment`). */
function realMoment(text: string): boolean {
  const m = MOMENT.exec(text);
  if (m === null) return false;
  const year = Number(text.slice(0, 4));
  const month = Number(text.slice(5, 7));
  const day = Number(text.slice(8, 10));
  const hour = Number(text.slice(11, 13));
  const minute = Number(text.slice(14, 16));
  const second = text.charAt(16) === ':' ? Number(text.slice(17, 19)) : 0;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > (days[month - 1] ?? 0)) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  const zone = m[3];
  return (
    zone === undefined ||
    zone.toUpperCase() === 'Z' ||
    (Number(zone.slice(1, 3)) <= 23 && Number(zone.slice(4, 6)) <= 59)
  );
}

/**
 * A canonical id or an ISO moment that is a real date: a mask would break it (a clock the tablet
 * reads back, an id the server joins on, under whatever key an event kind uses). A value that
 * only looks like a moment is text.
 */
const keptAsIs = (text: string): boolean => realMoment(text) || CANONICAL_ID.test(text);

/** A number above 2^53 no longer holds the digits typed: masked by its length (the server's
 * rule 3 for a card reference: all digits but the last four once there are more than 12). */
function maskedByLength(text: string): string {
  const digits = Array.from(text).flatMap((c, i) => (c >= '0' && c <= '9' ? [i] : []));
  if (digits.length <= 12) return text;
  const hidden = new Set(digits.slice(0, digits.length - KEEP));
  return Array.from(text)
    .map((c, i) => (hidden.has(i) ? MASK : c))
    .join('');
}

/**
 * An order event's `data` as the server masks it (`_json_texts`): strings, keys and every
 * number (a number above 2^53 by its length); the same shared vectors check both.
 */
function jsonTexts(value: Json): Json {
  if (typeof value === 'string') return keptAsIs(value) ? value : redactNote(value);
  if (typeof value === 'number') {
    const text = String(value);
    // by length too when written with an exponent (4.2424e-7): one word with an `e`
    // and a small one in fixed form (0.0000424...): its leading zeros join the digits in one
    // word of more than 19, which no rule of a note reads
    const beyond =
      Math.abs(value) > Number.MAX_SAFE_INTEGER + 1 ||
      text.includes('e') ||
      (value !== 0 && Math.abs(value) < 0.01);
    // a fraction of 13 or more significant digits too: a double drops a trailing zero and rounds
    // the rest, so the stored digits (plus a guess) could give a card back whole
    const longFraction =
      !Number.isInteger(value) && text.replace(/[^0-9]/g, '').replace(/^0+/, '').length >= 13;
    const noted = redactNote(text);
    const clean = !Number.isFinite(value)
      ? text
      : beyond
        ? maskedByLength(text)
        : longFraction
          ? maskedByLength(noted)
          : noted;
    return clean === text ? value : clean;
  }
  if (Array.isArray(value)) {
    const items = value.map(jsonTexts);
    return items.some((x, i) => x !== value[i]) ? items : value;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).map(
      ([k, v]) => [redactNote(k), jsonTexts(v), k] as const,
    );
    return entries.some(([k, v, old]) => k !== old || v !== value[old])
      ? Object.fromEntries(entries.map(([k, v]) => [k, v]))
      : value;
  }
  return value;
}

/** For the shared vectors test. */
export const jsonTextsForTests = (value: unknown): unknown => jsonTexts(value as Json);

/**
 * One text field of a document, redacted: the same object when it holds no number (so a caller
 * can tell nothing changed), else a copy with the field masked.
 */
function field<T extends object>(item: T, key: keyof T): T {
  const text = item[key];
  if (typeof text !== 'string') return item;
  const clean = redactNote(text);
  return clean === text ? item : { ...item, [key]: clean };
}

function each<T>(items: readonly T[], one: (item: T) => T): readonly T[] {
  const done = items.map(one);
  return done.some((x, i) => x !== items[i]) ? done : items;
}

function modifier(m: LineModifier): LineModifier {
  return field(m, 'name');
}

function orderLine(line: OrderLine): OrderLine {
  let out = field(line, 'note');
  if (out.modifiers !== undefined) {
    const modifiers = each(out.modifiers, modifier);
    if (modifiers !== out.modifiers) out = { ...out, modifiers: [...modifiers] };
  }
  if (out.void != null) {
    const voided = field(out.void, 'note');
    if (voided !== out.void) out = { ...out, void: voided };
  }
  return out; // `discount.note` stays: a proof signs it
}

function payment(payed: Payment): Payment {
  // A reference carries no signature: copies stored before #862 may still hold a raw number.
  let p = field(payed, 'reference');
  if (p.reversal == null) return p;
  const reversal = field(p.reversal, 'note');
  if (reversal !== p.reversal) p = { ...p, reversal };
  return p;
}

function event(e: OrderEvent): OrderEvent {
  let out = field(e, 'note');
  if (out.data != null) {
    const data = jsonTexts(out.data as Json);
    if (data !== (out.data as Json))
      out = { ...out, data: data as NonNullable<OrderEvent['data']> };
  }
  return out;
}

/**
 * The order with every text a person types masked, and the same object when there was nothing
 * to mask: its note and table label, the label of each check, each dish's note and option names
 * and void note, each reversal's note, each event's note and `data`.
 */
export function redactOrderTexts(order: Order): Order {
  let out = field(field(field(order, 'note'), 'table_label'), 'name'); // #1246: the name too
  // A document from an older build may lack a list: the type says it is there, the disk may not.
  const held = Array.isArray(out.checks) ? (out.checks as readonly Check[]) : undefined;
  if (held !== undefined) {
    const checks = each(held, (c) => field(c, 'label'));
    if (checks !== held) out = { ...out, checks: [...checks] };
  }
  if (out.lines !== undefined) {
    const lines = each(out.lines, orderLine);
    if (lines !== out.lines) out = { ...out, lines: [...lines] };
  }
  if (out.payments !== undefined) {
    const payments = each(out.payments, payment);
    if (payments !== out.payments) out = { ...out, payments: [...payments] };
  }
  if (out.events !== undefined) {
    const events = each(out.events, event);
    if (events !== out.events) out = { ...out, events: [...events] };
  }
  return out;
}

function close(c: ShiftClose): ShiftClose {
  return field(field(c, 'note'), 'recount_reason');
}

function received(r: ShiftReceived): ShiftReceived {
  if (r.close == null) return r;
  const done = close(r.close);
  return done === r.close ? r : { ...r, close: done };
}

/** The shift with the texts of its close, of what the server received and of its clearance masked. */
export function redactShiftTexts(shift: Shift): Shift {
  let out = shift;
  if (shift.close != null) {
    const done = close(shift.close);
    if (done !== shift.close) out = { ...out, close: done };
  }
  if (shift.received !== undefined) {
    const values = each(shift.received, received);
    if (values !== shift.received) out = { ...out, received: [...values] };
  }
  if (shift.recount != null) {
    const recount = received(shift.recount);
    if (recount !== shift.recount) out = { ...out, recount };
  }
  if (shift.resolution != null) {
    const resolution = field(shift.resolution, 'reason');
    if (resolution !== shift.resolution) out = { ...out, resolution };
  }
  // TM-2258: a correction's "Otro" reason is typed text too (its proof signed it before this)
  if (shift.float_corrections !== undefined) {
    const values = each(shift.float_corrections, (c) => field(c, 'reason'));
    if (values !== shift.float_corrections) out = { ...out, float_corrections: [...values] };
  }
  return out;
}

export function redactCashMovement(movement: CashMovement): CashMovement {
  return field(movement, 'note');
}
