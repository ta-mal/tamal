import type { Discount, PinVerifier } from '@tamal/api-client';
import { concat, constantTimeEqual, fromBase64, toBase64, utf8 } from '../lib/bytes';

/**
 * The PIN sums of contract section 5.7, with WebCrypto and no network.
 *
 *   pin key       = PBKDF2-HMAC-SHA-256(digits, salt, iterations)      32 bytes
 *   verifier hash = HMAC-SHA-256(verifier key, "tamal/pin-verifier/v1" + pin key)
 *   proof key     = HMAC-SHA-256(verifier key, "tamal/pin-proof/v1" + pin key)
 *   proof         = HMAC-SHA-256(proof key, message)
 *
 * The verifier key lives in the device vault, never beside the verifiers. The PIN is handled as
 * digits, never made into a string, and the bytes are zeroed after use.
 */

export class UnsupportedVerifierError extends Error {
  override name = 'UnsupportedVerifierError';
}

const SCHEME = 'pbkdf2-sha256+device-key';
const MIN_ITERATIONS = 100_000;
const MAX_ITERATIONS = 5_000_000;
export const MIN_PIN_DIGITS = 4;
export const MAX_PIN_DIGITS = 6;

/** What a right PIN gives: the key that signs this person's proofs, for this moment only. */
export interface PinKeys {
  proofKey: Uint8Array<ArrayBuffer>;
}

/** Throws `UnsupportedVerifierError` when this verifier cannot be checked here (no PIN typed). */
export function assertCheckable(verifier: PinVerifier): void {
  parse(verifier);
}

function parse(verifier: PinVerifier): { salt: Uint8Array<ArrayBuffer>; hash: Uint8Array } {
  // A value from the server: a newer scheme can arrive before this app knows it.
  const algo: string = verifier.algo ?? SCHEME;
  if (algo !== SCHEME) {
    throw new UnsupportedVerifierError('Unknown PIN scheme.');
  }
  const { iterations, digits } = verifier;
  if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
    throw new UnsupportedVerifierError('PIN verifier rounds out of range.');
  }
  if (!Number.isInteger(digits) || digits < MIN_PIN_DIGITS || digits > MAX_PIN_DIGITS) {
    throw new UnsupportedVerifierError('PIN verifier length out of range.');
  }
  try {
    const salt = fromBase64(verifier.salt_b64);
    const hash = fromBase64(verifier.hash_b64);
    if (salt.length < 8 || hash.length !== 32) throw new Error('size');
    return { salt, hash };
  } catch {
    throw new UnsupportedVerifierError('PIN verifier is damaged.');
  }
}

async function hmac(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

/**
 * The proof key when `digits` is this verifier's PIN, else null. Throws
 * `UnsupportedVerifierError` when the verifier cannot be checked here.
 */
export async function checkPin(
  digits: readonly number[],
  verifier: PinVerifier,
  verifierKey: Uint8Array<ArrayBuffer>,
): Promise<PinKeys | null> {
  const { salt, hash } = parse(verifier);
  const valid =
    digits.length === verifier.digits &&
    digits.every((d) => Number.isInteger(d) && d >= 0 && d < 10);
  // A PIN of the wrong shape still costs one derivation, so the answer takes the same time.
  const pin = new Uint8Array(valid ? digits.length : verifier.digits);
  if (valid) digits.forEach((d, i) => (pin[i] = 0x30 + d));
  let pinKey: Uint8Array | null = null;
  const copies: Uint8Array[] = [];
  try {
    const base = await crypto.subtle.importKey('raw', pin, 'PBKDF2', false, ['deriveBits']);
    pinKey = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: verifier.iterations },
        base,
        256,
      ),
    );
    // Each message holds a copy of the pin key: they are zeroed too.
    const forVerifier = concat(utf8('tamal/pin-verifier/v1'), pinKey);
    copies.push(forVerifier);
    const mine = await hmac(verifierKey, forVerifier);
    const same = constantTimeEqual(mine, hash) && valid;
    if (!same) return null;
    const forProof = concat(utf8('tamal/pin-proof/v1'), pinKey);
    copies.push(forProof);
    return { proofKey: await hmac(verifierKey, forProof) };
  } finally {
    copies.forEach((c) => c.fill(0));
    pinKey?.fill(0);
    pin.fill(0);
  }
}

export function sessionMessage(
  id: string,
  staffId: string,
  deviceId: string,
  startedAtMs: number,
): string {
  return ['tamal/pin-session/v1', id, staffId, deviceId, String(Math.floor(startedAtMs))].join(
    '\n',
  );
}

/** What a manager's PIN can allow (contract 5.7: the word of the kind of thing). */
export type AuthorizedThing =
  | 'void'
  | 'reversal'
  // A manager's refund of a QR payment, online (#880): its own subject, never a reversal's.
  | 'qr_refund'
  // A manager's mark of a dish sold out, or back (#1244): the dish's id, one subject for each
  // way, so a proof that marked a dish never puts it back.
  | 'item_sold_out'
  | 'item_available'
  // #1728: a mark "Hasta que lo quite" signs its own subject, so a proof of "Por hoy" is never
  // sent again as one that never ends.
  | 'item_sold_out_kept';

/**
 * The order events a manager's PIN can allow with the event message: a reopen, a cancel and
 * (#1580) a vouch for an event the server could not prove. A dish refunded on a closed check has
 * its own message, which signs its money (#1689, `dishRefundAuthorizationMessage`).
 * A "Se fue sin pagar" has its own too, which signs its amount (#1994, `walkoutAuthorizationMessage`).
 */
// #2001: `merged_in`, a join into a bill with a discount on all of it (`joinNeedsDiscount`).
export type AuthorizedEventKind = 'reopened' | 'cancelled' | 'event_vouched' | 'merged_in';

/** The highest cycle (`reopen_count`) the contract allows (`MAX_COUNT`). */
const MAX_CYCLE = 9999;

/**
 * What a manager's PIN allows for an order event (#1082, proposed, contract v0.56.0): the
 * event's id, its kind, the order's id, the device that wrote it and the event's `at`. So a
 * proof made for a reopen is no proof of a cancel, nor of an event of another order.
 * #1090 (proposed, v0.57.0, message v3): also the event's cycle (`data.cycle`: the
 * `reopen_count` a cancel ends, the one a reopen starts), so a cancel approved for one cycle
 * is no proof for another.
 */
export function eventAuthorizationMessage(
  staffId: string,
  deviceId: string,
  eventId: string,
  atMs: number,
  kind: AuthorizedEventKind,
  orderId: string,
  cycle: number,
): string {
  if (!Number.isInteger(cycle) || cycle < 0 || cycle > MAX_CYCLE) {
    throw new Error(`An event cycle is a whole number from 0 to ${MAX_CYCLE}.`);
  }
  return [
    'tamal/pin-authorization/v3',
    staffId.toLowerCase(),
    deviceId.toLowerCase(),
    'event',
    eventId.toLowerCase(),
    String(Math.floor(atMs)),
    kind,
    orderId.toLowerCase(),
    String(cycle),
  ].join('\n');
}

/** The proof of `eventAuthorizationMessage`; zeroes `keys` when done, also when it fails. */
export async function proveEventAuthorization(
  keys: PinKeys,
  staffId: string,
  deviceId: string,
  eventId: string,
  atMs: number,
  kind: AuthorizedEventKind,
  orderId: string,
  cycle: number,
): Promise<string> {
  try {
    return toBase64(
      await hmac(
        keys.proofKey,
        utf8(eventAuthorizationMessage(staffId, deviceId, eventId, atMs, kind, orderId, cycle)),
      ),
    );
  } finally {
    keys.proofKey.fill(0);
  }
}

/**
 * What a manager's PIN allows for a line's price under the floor (#791, proposed, contract
 * v0.39.0): the line's id, the price, the device that rings it and the instant.
 */
export function priceAuthorizationMessage(
  staffId: string,
  deviceId: string,
  lineId: string,
  atMs: number,
  price: number,
): string {
  return [
    'tamal/pin-authorization/v2',
    staffId.toLowerCase(),
    deviceId.toLowerCase(),
    'line_price',
    lineId.toLowerCase(),
    String(Math.floor(atMs)),
    String(price),
  ].join('\n');
}

/** The proof of `priceAuthorizationMessage`; zeroes `keys` when done, also when it fails. */
export async function provePriceAuthorization(
  keys: PinKeys,
  staffId: string,
  deviceId: string,
  lineId: string,
  atMs: number,
  price: number,
): Promise<string> {
  try {
    return toBase64(
      await hmac(
        keys.proofKey,
        utf8(priceAuthorizationMessage(staffId, deviceId, lineId, atMs, price)),
      ),
    );
  } finally {
    keys.proofKey.fill(0);
  }
}

/**
 * What a manager's PIN allows for a big tip (#858, proposed, contract v0.46.0): the payment's
 * id, its tip, the device that took it and the payment's `created_at`.
 */
export function tipAuthorizationMessage(
  staffId: string,
  deviceId: string,
  paymentId: string,
  atMs: number,
  tip: number,
): string {
  return [
    'tamal/pin-authorization/v2',
    staffId.toLowerCase(),
    deviceId.toLowerCase(),
    'tip',
    paymentId.toLowerCase(),
    String(Math.floor(atMs)),
    String(tip),
  ].join('\n');
}

/** The proof of `tipAuthorizationMessage`; zeroes `keys` when done, also when it fails. */
export async function proveTipAuthorization(
  keys: PinKeys,
  staffId: string,
  deviceId: string,
  paymentId: string,
  atMs: number,
  tip: number,
): Promise<string> {
  try {
    return toBase64(
      await hmac(
        keys.proofKey,
        utf8(tipAuthorizationMessage(staffId, deviceId, paymentId, atMs, tip)),
      ),
    );
  } finally {
    keys.proofKey.fill(0);
  }
}

/** What a cash movement proof signs besides its id, kind and amount (#1032). */
export interface CashMovementSigned {
  kind: string;
  /** Centavos as stored: a correction's is signed. */
  amount: number;
  shiftId: string;
  /** The person who asked (`created_by`). */
  createdBy: string;
  reasonCode: string;
  correctsId: string | null;
  expenseCategoryId: string | null;
  note: string | null;
  /** #1487: a receipt of a closed shift's cash (`from_shift_id`) signs the waiter and the shift. */
  fromStaffId?: string | null;
  fromShiftId?: string | null;
}

/**
 * What a manager's PIN allows for a cash movement, or its correction, to a person without
 * `pos.cash_movement` (#1028, #1030, #1032, proposed, contract v0.54.14): the movement's id,
 * its kind and its amount in centavos as stored (a correction's is signed), its shift, the
 * person who asked, the movement it corrects, its reason, its expense category and its note (`-` for none; the note
 * as the base64 of its UTF-8), the device that made it and its `created_at`.
 */
export function cashMovementAuthorizationMessage(
  staffId: string,
  deviceId: string,
  movementId: string,
  atMs: number,
  moved: CashMovementSigned,
): string {
  if (!/^[a-z_]{1,30}$/.test(moved.kind)) {
    throw new Error('a cash movement kind is 1 to 30 of a-z and _');
  }
  if (!/^[a-z0-9_]{1,60}$/.test(moved.reasonCode)) {
    throw new Error("a cash movement's reason is 1 to 60 of a-z, 0-9 and _");
  }
  // #1487 (v0.94.0): two more parts at the end, only for a receipt of a closed shift's cash; any
  // other movement signs what it did before
  const late = moved.fromShiftId == null ? [] : [moved.fromShiftId.toLowerCase()];
  if (late.length > 0) {
    if (moved.fromStaffId == null)
      throw new Error('a receipt from a closed shift names its waiter');
    late.unshift(moved.fromStaffId.toLowerCase());
  }
  return [
    'tamal/pin-authorization/v2',
    staffId.toLowerCase(),
    deviceId.toLowerCase(),
    'cash_movement',
    movementId.toLowerCase(),
    String(Math.floor(atMs)),
    moved.kind,
    String(moved.amount),
    moved.shiftId.toLowerCase(),
    moved.createdBy.toLowerCase(),
    moved.correctsId === null ? '-' : moved.correctsId.toLowerCase(),
    moved.reasonCode,
    moved.expenseCategoryId === null ? '-' : moved.expenseCategoryId.toLowerCase(),
    moved.note === null ? '-' : toBase64(utf8(moved.note)),
    ...late,
  ].join('\n');
}

/** The proof of `cashMovementAuthorizationMessage`; zeroes `keys` when done, also on failure. */
export async function proveCashMovementAuthorization(
  keys: PinKeys,
  staffId: string,
  deviceId: string,
  movementId: string,
  atMs: number,
  moved: CashMovementSigned,
): Promise<string> {
  try {
    return toBase64(
      await hmac(
        keys.proofKey,
        utf8(cashMovementAuthorizationMessage(staffId, deviceId, movementId, atMs, moved)),
      ),
    );
  } finally {
    keys.proofKey.fill(0);
  }
}

/** What a recount proof signs besides the shift (#175). */
export interface RecountSigned {
  /** The person who counts again (`ShiftClose.by`). */
  by: string;
  /** The new count, in centavos. */
  countedCash: number;
  /** Why (`ShiftClose.recount_reason`), as saved. */
  reason: string;
}

/**
 * What a manager's PIN allows for the closer's recount (#175, proposed, contract v0.155.0,
 * "recontar-pin"): the shift, the person who counts, the count in centavos and the reason (the
 * base64 of its UTF-8), the device that wrote it and the recount's `at`.
 */
export function recountAuthorizationMessage(
  staffId: string,
  deviceId: string,
  shiftId: string,
  atMs: number,
  signed: RecountSigned,
): string {
  return [
    'tamal/pin-authorization/v2',
    staffId.toLowerCase(),
    deviceId.toLowerCase(),
    'shift_recount',
    shiftId.toLowerCase(),
    String(Math.floor(atMs)),
    signed.by.toLowerCase(),
    String(signed.countedCash),
    toBase64(utf8(signed.reason)),
  ].join('\n');
}

/** The proof of `recountAuthorizationMessage`; zeroes `keys` when done, also on failure. */
export async function proveRecountAuthorization(
  keys: PinKeys,
  staffId: string,
  deviceId: string,
  shiftId: string,
  atMs: number,
  signed: RecountSigned,
): Promise<string> {
  try {
    return toBase64(
      await hmac(
        keys.proofKey,
        utf8(recountAuthorizationMessage(staffId, deviceId, shiftId, atMs, signed)),
      ),
    );
  } finally {
    keys.proofKey.fill(0);
  }
}

/** A discount's kind and value (the contract's `Discount`, #847). */
export type DiscountValue =
  // TM-2111: `cap`, the centavos a whole-bill percent a manager allowed takes at most.
  // TM-2277: `scope`, the group of lines a whole-bill percent covers ("Solo comida").
  | { kind: 'percent'; percent: string; cap?: number; scope?: 'food' | 'drinks' }
  | { kind: 'amount'; amount: number }
  // #1744: `qty` for a courtesy on some of a line's units (how many it makes free)
  | { kind: 'courtesy'; qty?: number };

/** What a discount proof signs (#847, #920): kind, value, reason and note. */
export type DiscountSigned = DiscountValue & { reasonCode: string; note: string | null };

/** What the proof of `given` signs: its kind and value (#847), reason and note (#920). */
export function discountSignedOf(given: Discount): DiscountSigned {
  const text = { reasonCode: given.reason_code, note: given.note ?? null };
  if (given.kind === 'percent') {
    const cap = given.cap == null ? {} : { cap: Number(given.cap) };
    const scope = given.scope == null ? {} : { scope: given.scope };
    return { kind: 'percent', percent: String(given.percent), ...cap, ...scope, ...text };
  }
  if (given.kind === 'amount') return { kind: 'amount', amount: Number(given.amount), ...text };
  return { kind: 'courtesy', ...(given.qty == null ? {} : { qty: given.qty }), ...text };
}

/** A plain decimal string in its shortest form (`5.0000` → `5`, `012.50` → `12.5`). */
export function shortDecimal(text: string): string {
  const [whole = '', fraction = ''] = text.split('.');
  const digits = whole.replace(/^0+(?=\d)/, '');
  const decimals = fraction.replace(/0+$/, '');
  return decimals === '' ? digits : `${digits}.${decimals}`;
}

/**
 * The value a discount proof signs: a percent in its shortest form, centavos, `-` for a courtesy,
 * or how many units a courtesy on some of a line's units makes free (#1744, `1`). TM-2111: a
 * percent with a cap signs it after a `/` in centavos (`50/4500`). TM-2277: a percent for one
 * group of lines signs it last, after an `@` (`20/3200@food`).
 */
export function discountValue(discount: DiscountValue): string {
  if (discount.kind === 'courtesy') return discount.qty == null ? '-' : String(discount.qty);
  if (discount.kind === 'amount') return String(discount.amount);
  const percent = shortDecimal(discount.percent);
  const value = discount.cap == null ? percent : `${percent}/${String(discount.cap)}`;
  return discount.scope == null ? value : `${value}@${discount.scope}`;
}

/** What a dish refund proof signs besides its event (#1689): its money, dishes, drawer and why. */
export interface DishRefundSigned {
  orderId: string;
  /** The order's `reopen_count` when it was made (`data.cycle`). */
  cycle: number;
  paymentId: string;
  /** The drawer that pays it (`data.shift_id`). */
  shiftId: string;
  /** As the event lists them (`data.items`): each quantity a plain decimal string. */
  items: readonly { line_id: string; qty: string }[];
  amount: number;
  tip: number;
  reasonCode: string | null;
  /** #1851: the "Devolver toda la cuenta" it is part of (`data.whole_bill_id`); none: null. */
  wholeBillId?: string | null;
}

/**
 * What a manager's PIN allows for a dish refunded on a closed bill (#1689, proposed, contract
 * v0.165.0, message v4): the event's id, the order, the cycle, the payment, the drawer, the
 * amount and the tip in centavos, the dishes (`line_id:qty`, each quantity in its shortest form,
 * joined by commas, in the event's order), the reason (`-` for none), the device that wrote it
 * and the event's `at`. So a proof made for a small refund is no proof of a bigger one, another
 * dish, another payment or another drawer. #1851 (v0.211.0): a part of a "Devolver toda la
 * cuenta" adds its `whole_bill_id` on one more line.
 */
export function dishRefundAuthorizationMessage(
  staffId: string,
  deviceId: string,
  eventId: string,
  atMs: number,
  refund: DishRefundSigned,
): string {
  if (!Number.isInteger(refund.cycle) || refund.cycle < 0 || refund.cycle > MAX_CYCLE) {
    throw new Error(`A refund's cycle is a whole number from 0 to ${MAX_CYCLE}.`);
  }
  if (![refund.amount, refund.tip].every((c) => Number.isSafeInteger(c) && c >= 0)) {
    throw new Error("A refund's amount and tip are whole centavos, 0 or more.");
  }
  if (refund.reasonCode !== null && !/^[a-z0-9_]{1,60}$/.test(refund.reasonCode)) {
    throw new Error("A refund's reason is 1 to 60 of a-z, 0-9 and _.");
  }
  if (refund.items.length === 0 || !refund.items.every((i) => /^\d+(\.\d+)?$/.test(i.qty))) {
    throw new Error('A refund names at least one dish, each with a plain decimal quantity.');
  }
  return [
    'tamal/pin-authorization/v4',
    staffId.toLowerCase(),
    deviceId.toLowerCase(),
    'dish_refund',
    eventId.toLowerCase(),
    String(Math.floor(atMs)),
    refund.orderId.toLowerCase(),
    String(refund.cycle),
    refund.paymentId.toLowerCase(),
    refund.shiftId.toLowerCase(),
    String(refund.amount),
    String(refund.tip),
    refund.items.map((i) => `${i.line_id.toLowerCase()}:${shortDecimal(i.qty)}`).join(','),
    refund.reasonCode ?? '-',
    // #1851: a part of a whole-bill refund signs its id on one more line
    ...(refund.wholeBillId == null ? [] : [refund.wholeBillId.toLowerCase()]),
  ].join('\n');
}

/** The proof of `dishRefundAuthorizationMessage`; zeroes `keys` when done, also on failure. */
export async function proveDishRefundAuthorization(
  keys: PinKeys,
  staffId: string,
  deviceId: string,
  eventId: string,
  atMs: number,
  refund: DishRefundSigned,
): Promise<string> {
  try {
    return toBase64(
      await hmac(
        keys.proofKey,
        utf8(dishRefundAuthorizationMessage(staffId, deviceId, eventId, atMs, refund)),
      ),
    );
  } finally {
    keys.proofKey.fill(0);
  }
}

/** What a change correction proof signs besides its event (#1810): the sale, drawer and change. */
export interface ChangeFixSigned {
  orderId: string;
  /** The order's `reopen_count` when it was made (`data.cycle`). */
  cycle: number;
  paymentId: string;
  /** The drawer the change came out of (`data.shift_id`). */
  shiftId: string;
  /** The change the guest really got, in whole centavos (`data.change_given`). */
  changeGiven: number;
}

/**
 * What a manager's PIN allows for a "Corregir cambio" (#1810, proposed, contract v0.203.0,
 * message v4): the event's id, the order, the cycle, the payment, the drawer and the change given
 * in centavos, the device that wrote it and the event's `at`. So a proof made for one amount is
 * no proof of another, another payment or another drawer.
 */
export function changeFixAuthorizationMessage(
  staffId: string,
  deviceId: string,
  eventId: string,
  atMs: number,
  fix: ChangeFixSigned,
): string {
  if (!Number.isInteger(fix.cycle) || fix.cycle < 0 || fix.cycle > MAX_CYCLE) {
    throw new Error(`A change correction's cycle is a whole number from 0 to ${MAX_CYCLE}.`);
  }
  if (!Number.isSafeInteger(fix.changeGiven) || fix.changeGiven < 0) {
    throw new Error("A change correction's change given is whole centavos, 0 or more.");
  }
  return [
    'tamal/pin-authorization/v4',
    staffId.toLowerCase(),
    deviceId.toLowerCase(),
    'change_fix',
    eventId.toLowerCase(),
    String(Math.floor(atMs)),
    fix.orderId.toLowerCase(),
    String(fix.cycle),
    fix.paymentId.toLowerCase(),
    fix.shiftId.toLowerCase(),
    String(fix.changeGiven),
  ].join('\n');
}

/** The proof of `changeFixAuthorizationMessage`; zeroes `keys` when done, also on failure. */
export async function proveChangeFixAuthorization(
  keys: PinKeys,
  staffId: string,
  deviceId: string,
  eventId: string,
  atMs: number,
  fix: ChangeFixSigned,
): Promise<string> {
  try {
    return toBase64(
      await hmac(
        keys.proofKey,
        utf8(changeFixAuthorizationMessage(staffId, deviceId, eventId, atMs, fix)),
      ),
    );
  } finally {
    keys.proofKey.fill(0);
  }
}

/** #1994: what a "Se fue sin pagar" proof signs besides its event: the order, cycle and amount. */
export interface WalkoutSigned {
  orderId: string;
  /** The order's `reopen_count` (`data.cycle`). */
  cycle: number;
  /** What the bill owed on the device (`data.amount`), whole centavos above 0. */
  amount: number;
}

/**
 * #1994 (proposed, "fuga-gerente", message v4): what a manager's PIN allows for a "Se fue sin
 * pagar": this event on this order, in this cycle, for this amount, so a proof made for one
 * amount never passes for a bigger one. Byte for byte as
 * `tamal_contracts.pin.walkout_authorization_message`.
 */
export function walkoutAuthorizationMessage(
  staffId: string,
  deviceId: string,
  eventId: string,
  atMs: number,
  walkout: WalkoutSigned,
): string {
  if (!Number.isInteger(walkout.cycle) || walkout.cycle < 0 || walkout.cycle > MAX_CYCLE) {
    throw new Error(`A walkout's cycle is a whole number from 0 to ${MAX_CYCLE}.`);
  }
  if (!Number.isSafeInteger(walkout.amount) || walkout.amount <= 0) {
    throw new Error("A walkout's amount is whole centavos, more than 0.");
  }
  return [
    'tamal/pin-authorization/v4',
    staffId.toLowerCase(),
    deviceId.toLowerCase(),
    'walkout',
    eventId.toLowerCase(),
    String(Math.floor(atMs)),
    walkout.orderId.toLowerCase(),
    String(walkout.cycle),
    String(walkout.amount),
  ].join('\n');
}

/** The proof of `walkoutAuthorizationMessage`; zeroes `keys` when done, also on failure. */
export async function proveWalkoutAuthorization(
  keys: PinKeys,
  staffId: string,
  deviceId: string,
  eventId: string,
  atMs: number,
  walkout: WalkoutSigned,
): Promise<string> {
  try {
    return toBase64(
      await hmac(
        keys.proofKey,
        utf8(walkoutAuthorizationMessage(staffId, deviceId, eventId, atMs, walkout)),
      ),
    );
  } finally {
    keys.proofKey.fill(0);
  }
}

/**
 * What a manager's PIN allows for a discount (#847, #920, proposed, contract v0.51.0, message
 * v3): the line's (or order's) id, the discount's kind and value, its reason and note, the
 * device that gave it and the discount's `at`. The note is the base64 of its UTF-8 (`-` for
 * none), so nothing in it can pass for the line feed that ends a part.
 */
export function discountAuthorizationMessage(
  staffId: string,
  deviceId: string,
  thing: 'line_discount' | 'order_discount',
  thingId: string,
  atMs: number,
  discount: DiscountSigned,
): string {
  if (!/^[a-z0-9_]{1,60}$/.test(discount.reasonCode)) {
    throw new Error('a discount reason is 1 to 60 of a-z, 0-9 and _');
  }
  return [
    'tamal/pin-authorization/v3',
    staffId.toLowerCase(),
    deviceId.toLowerCase(),
    thing,
    thingId.toLowerCase(),
    String(Math.floor(atMs)),
    discount.kind,
    discountValue(discount),
    discount.reasonCode,
    discount.note === null ? '-' : toBase64(utf8(discount.note)),
  ].join('\n');
}

/** The proof of `discountAuthorizationMessage`; zeroes `keys` when done, also when it fails. */
export async function proveDiscountAuthorization(
  keys: PinKeys,
  staffId: string,
  deviceId: string,
  thing: 'line_discount' | 'order_discount',
  thingId: string,
  atMs: number,
  discount: DiscountSigned,
): Promise<string> {
  try {
    return toBase64(
      await hmac(
        keys.proofKey,
        utf8(discountAuthorizationMessage(staffId, deviceId, thing, thingId, atMs, discount)),
      ),
    );
  } finally {
    keys.proofKey.fill(0);
  }
}

export function authorizationMessage(
  staffId: string,
  deviceId: string,
  thing: AuthorizedThing,
  thingId: string,
  atMs: number,
): string {
  return [
    'tamal/pin-authorization/v1',
    staffId.toLowerCase(),
    deviceId.toLowerCase(),
    thing,
    thingId.toLowerCase(),
    String(Math.floor(atMs)),
  ].join('\n');
}

/**
 * The proof that this person's PIN allowed this one thing at this instant. It zeroes
 * `keys` when done, also when it fails: a proof key is for one proof.
 */
export async function proveAuthorization(
  keys: PinKeys,
  staffId: string,
  deviceId: string,
  thing: AuthorizedThing,
  thingId: string,
  atMs: number,
): Promise<string> {
  try {
    return toBase64(
      await hmac(
        keys.proofKey,
        utf8(authorizationMessage(staffId, deviceId, thing, thingId, atMs)),
      ),
    );
  } finally {
    keys.proofKey.fill(0);
  }
}

/** The proof of a PIN session; the caller forgets `keys` right after. */
export async function proveSession(
  keys: PinKeys,
  id: string,
  staffId: string,
  deviceId: string,
  startedAtMs: number,
): Promise<string> {
  const message = sessionMessage(
    id.toLowerCase(),
    staffId.toLowerCase(),
    deviceId.toLowerCase(),
    startedAtMs,
  );
  return toBase64(await hmac(keys.proofKey, utf8(message)));
}
