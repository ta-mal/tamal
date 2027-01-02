import type {
  Centavos,
  DecimalString,
  Discount,
  DiscountScope,
  LineAllergy,
  Location,
  MenuItem,
  ModifierGroup,
  Order,
  OrderEvent,
  OrderLine,
  Totals,
} from '@tamal/api-client';
import {
  computeOrder,
  discountAmount,
  lineGross,
  MONEY_LIMITS,
  orderDiscountBase,
} from '@tamal/money';
import { newDishCheck } from './activeCheck'; // #1737
import { centerChecks } from './regroup'; // #2018
import { allergyOf, sameAllergy } from './allergyDocs'; // #1547
import { partSent } from './comboParts'; // #1725
import { type Births, birthsOf, instantUs } from './copyOf'; // #1445
import { netDues } from './leftoverChecks';
import { activeQrCheckouts, isOverpaid } from './qrPay';

/**
 * Every change a device makes to an order, as a pure function: the order as it is, what the
 * person did, who and when; the order as it becomes. Nothing here touches a database
 * (`orderStore.ts` saves the result).
 *
 * These are the client's rules of the contract (docs/tamal/03-api-contract.md section 5.3):
 * - ids are made on the device (UUIDv7) and never reused;
 * - a line is added and never rewritten: a new quantity, other options or another note is a
 *   new line that names the one it replaces (`replaces_line_id`), and the old one is
 *   `superseded_by` it, worked out here so the amounts are right before any push;
 * - a line taken back before it was sent is voided with its own reason, no manager needed;
 * - every result carries every amount, computed by `@tamal/money`.
 *
 * A change that changes nothing returns the order it was given, the same object.
 */

/** A rule the person can act on (`code`), or `invalid` for a bug. */
export class PosError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PosError';
  }
}

/** Who is doing it, on which device and when (the device's clock, in ms). */
export interface Actor {
  by: string;
  deviceId: string;
  now: number;
}

// Ids, instants, business date ----------------------------------------------------------------

let lastMs = -1;
let counter = 0;

/**
 * UUID version 7 (RFC 9562): the time in ms, then a counter, so ids made in one millisecond, or
 * after the clock was set back, still sort in the order they were made. The contract breaks a
 * tie between two lines made at the same instant by their id.
 */
export function uuidv7(nowMs: number = Date.now()): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  if (nowMs > lastMs) {
    lastMs = nowMs;
    counter = (((bytes[6] ?? 0) & 0x07) << 8) | (bytes[7] ?? 0);
  } else {
    counter += 1;
    if (counter > 0xfff) {
      lastMs += 1;
      counter = 0;
    }
  }
  let time = lastMs;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = time % 256;
    time = Math.floor(time / 256);
  }
  bytes[6] = 0x70 | (counter >> 8);
  bytes[7] = counter & 0xff;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The business date of an instant: a plain date in the location's time zone, where a sale
 * before the cutoff belongs to the day before (contract section 1, rule 4). The server applies
 * the same rule again on the first push.
 */
export function businessDate(instant: string, timeZone: string, cutoff: string): string {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const moment = new Date(instant);
  for (const part of format.formatToParts(moment)) parts[part.type] = Number(part.value);
  const { year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = parts;
  // #1776: the cutoff as the server sends it, `HH:MM:SS` with any fraction, compared to the
  // millisecond as the server compares it (the shared vectors, business_day.json). Not anchored
  // at the end: a tail it does not know is ignored, never a sale the tablet refuses to write
  const match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?/.exec(cutoff);
  if (match === null) throw new PosError('invalid', `not a time of day: ${cutoff}`);
  const micros = Number((match[4] ?? '').padEnd(6, '0'));
  const cutoffMs =
    (Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? '0')) * 1000 +
    Math.ceil(micros / 1000);
  const localMs = (hour * 3600 + minute * 60 + second) * 1000 + moment.getUTCMilliseconds();
  const date = new Date(Date.UTC(year, month - 1, localMs < cutoffMs ? day - 1 : day));
  return date.toISOString().slice(0, 10);
}

/**
 * #1507: the location's business today at `instant` (`businessDate`, as an order's own
 * `business_date` is written); null when its time zone or cutoff cannot be read.
 */
export function businessToday(
  location: Pick<Location, 'timezone' | 'business_day_cutoff'>,
  instant: string,
): string | null {
  try {
    return businessDate(instant, location.timezone, location.business_day_cutoff);
  } catch {
    return null;
  }
}

/**
 * TM-2153: whether an order's `business_date` is the business day `today` for what "today" shows
 * (Mi turno's sales and tips, the tips owed). A date after `today` was stamped on a tablet whose
 * clock ran fast, so it counts as today's: the waiter's sale shows, and the cashier's tips agree.
 * ISO dates compare as text.
 */
export function ofBusinessToday(businessDate: string, today: string | null): boolean {
  return today !== null && businessDate >= today;
}

export const instantOf = (ms: number): string => new Date(ms).toISOString();

// The totals and the family rule ---------------------------------------------------------------

const ZERO = 0 as Centavos;

export function noTotals(): Totals {
  return {
    gross: ZERO,
    subtotal: ZERO,
    discount: ZERO,
    tax: ZERO,
    total: ZERO,
    tip: ZERO,
    paid: ZERO,
    due: ZERO,
  };
}

/**
 * Lines joined by `replaces_line_id` are one family (contract 5.1 rule 10). In a family a
 * voided line never counts, a sent line counts, and when none was sent the one created last
 * counts (a copy as born, #1445); every other line is superseded by it. Worked out anew.
 */
function withSupersession(lines: readonly OrderLine[], births: Births): OrderLine[] {
  const root = new Map<string, string>();
  const find = (lineId: string): string => {
    let at = lineId;
    while ((root.get(at) ?? at) !== at) at = root.get(at) ?? at;
    return at;
  };
  for (const line of lines) root.set(line.id, line.id);
  // #1440: lines naming one the order does not hold (a fold's copies) are one family, by that id.
  for (const line of lines) {
    if (line.replaces_line_id != null && !root.has(line.replaces_line_id)) {
      root.set(line.replaces_line_id, line.replaces_line_id);
    }
  }
  for (const line of lines) {
    if (line.replaces_line_id != null) {
      root.set(find(line.id), find(line.replaces_line_id));
    }
  }
  const families = new Map<string, OrderLine[]>();
  for (const line of lines) {
    const key = find(line.id);
    families.set(key, [...(families.get(key) ?? []), line]);
  }
  // By the instant to the microsecond, as the server (#1565); a copy by its version's birth (#1445).
  const born = (l: OrderLine) => births.get(l.id.toLowerCase()) ?? instantUs(l.created_at);
  const newest = (a: OrderLine, b: OrderLine) => born(a) - born(b) || (a.id < b.id ? -1 : 1);
  const supersededBy = new Map<string, string | null>();
  for (const family of families.values()) {
    const alive = family.filter((line) => line.void == null);
    const sent = alive.filter((line) => line.sent_at != null);
    // #1440: a line beats every line it names, whatever their clocks (a copy two tablets wrote
    // under one id keeps the `created_at` of the push the server got first).
    const named = new Set(alive.map((line) => line.replaces_line_id));
    const heads = alive.filter((line) => !named.has(line.id));
    const newestOnes = heads.length > 0 ? heads : alive;
    const counting =
      sent.length > 0 ? sent : [[...newestOnes].sort(newest).pop()].filter((l) => l != null);
    const last = [...counting].sort(newest).pop();
    for (const line of family) {
      const counts = counting.includes(line);
      supersededBy.set(line.id, counts || line.void != null || last === undefined ? null : last.id);
    }
  }
  return lines.map((line) => {
    const next = supersededBy.get(line.id) ?? null;
    return (line.superseded_by ?? null) === next ? line : { ...line, superseded_by: next };
  });
}

/** The change in the form every saved order has: families settled, every amount computed. */
export function saved(
  order: Order,
  now: string,
  patch: Partial<Order>,
  events: OrderEvent[] = [],
): Order {
  const all = [...(order.events ?? []), ...events];
  const lines = withSupersession(patch.lines ?? order.lines ?? [], birthsOf(all, order.id));
  return computeOrder({
    ...order,
    ...patch,
    lines,
    events: all,
    updated_at: Date.parse(now) > Date.parse(order.updated_at) ? now : order.updated_at,
  });
}

// Opening --------------------------------------------------------------------------------------

export interface OpenOrder {
  location: Pick<Location, 'id' | 'timezone' | 'business_day_cutoff'>;
  /** The device's next human number (`A-0017`). */
  folio: string;
  table: { id: string; label: string } | null;
  /** With no table: takeout (the default) or a quick sale at the counter. A table wins. */
  channel?: 'takeout' | 'counter';
  /** How many people sit at the table, when the waiter said (optional). */
  guests?: number | null;
  /** #1246: the optional name of an order with no table (already cleaned by the caller). */
  name?: string | null;
  /**
   * #1817: "+ Agregar" on a paid take-out: the id of the bill this one goes out with, kept on the
   * `opened` event (`data.add_on_of`). Only for a take-out with no table.
   */
  addOnOf?: string | null;
  /** #1883: the table note said before the first dish (trimmed here; blank is none). */
  note?: string | null;
}

/** The longest name of an order with no table (contract `OrderName`). */
export const MAX_ORDER_NAME = 40;

/**
 * #1246: a name as typed, cleaned: spaces trimmed and runs of them folded to one; blank is no
 * name (null). A name over 40 characters is refused, never cut.
 */
export function cleanName(name: string | null | undefined): string | null {
  const clean = (name ?? '').replace(/\s+/gu, ' ').trim();
  if (clean === '') return null;
  if (clean.length > MAX_ORDER_NAME) {
    throw new PosError('bad_name', 'the name of an order is up to 40 characters');
  }
  return clean;
}

/** A dine-in order (or takeout or quick sale with no table) for the person at the screen, with no lines yet. */
export function openOrder(input: OpenOrder, actor: Actor): Order {
  const at = instantOf(actor.now);
  const checkId = uuidv7(actor.now);
  return computeOrder({
    id: uuidv7(actor.now),
    location_id: input.location.id,
    business_date: businessDate(at, input.location.timezone, input.location.business_day_cutoff),
    folio: input.folio,
    channel: input.table === null ? (input.channel ?? 'takeout') : 'dine_in',
    table_id: input.table?.id ?? null,
    table_label: input.table?.label ?? null,
    guests: input.guests ?? null,
    status: 'open',
    split_mode: 'none',
    reopen_count: 0,
    opened_at: at,
    opened_by: actor.by,
    assigned_to: actor.by,
    device_id: actor.deviceId,
    closed_at: null,
    cancelled_at: null,
    merged_into_order_id: null,
    // #1883: a note at the opening has no clock yet: as created, older than any change (5.1).
    note: input.table === null ? null : textOrNull(input.note),
    name: input.table === null ? cleanName(input.name) : null,
    discount: null,
    changed_at: {
      table: null,
      guests: null,
      assigned_to: null,
      note: null,
      name: null,
      channel: null,
      discount: null,
      split: null,
    },
    lines: [],
    checks: [
      {
        id: checkId,
        seq: 1,
        label: null,
        equal_part: null,
        in_split: true,
        status: 'open',
        fiscal_status: 'none',
        totals: noTotals(),
      },
    ],
    payments: [],
    events: [
      {
        id: uuidv7(actor.now),
        kind: 'opened',
        at,
        by: actor.by,
        authorized_by: null,
        device_id: actor.deviceId,
        reason_code: null,
        note: null,
        data:
          input.table === null &&
          (input.channel ?? 'takeout') === 'takeout' &&
          input.addOnOf != null &&
          input.addOnOf !== ''
            ? { add_on_of: input.addOnOf }
            : {},
      },
    ],
    totals: noTotals(),
    updated_at: at,
    flags: [],
  });
}

// Lines ----------------------------------------------------------------------------------------

export interface LineInput {
  /** The dish as the menu on the device has it now: its name, price and tax are copied. */
  item: MenuItem;
  /** The groups the dish names (`item.modifier_group_ids`), from the same menu. */
  groups?: readonly ModifierGroup[];
  /** The options taken, by id. Each once unless `qty` says more. */
  options?: readonly { optionId: string; qty?: number }[];
  /**
   * #1725: the station this dish goes to on this device: its own when the device knows it, else
   * the first kitchen station (as `sendOrder` routes it). An option made there is the dish's own
   * part. Left out: the dish's `station_id`.
   */
  sentTo?: string | null;
  /** Whole, from 1. Left out: 1. */
  qty?: number;
  /** A dish sold by weight: the kilos as text ("0.35"), to the gram. `qty` is not used. */
  weightKg?: string;
  /** An open-price dish: its price in centavos (per kilo when it is also sold by weight). */
  unitPrice?: number;
  note?: string | null;
  /** #1547: the guest's allergy ("Alergia" in the note sheet). Set once with the line. */
  allergy?: LineAllergy | null;
  seat?: number | null;
  /**
   * #1737: the check the waiter is ordering for (the current check of a split by dish). Ignored
   * when it may not be picked (another split, a payment standing on it, gone from the split).
   */
  checkId?: string | null;
  /**
   * Join the unsent line that is this very dish (same price, options, note, seat) by replacing
   * it with one line of both quantities: five taps are one line of five for the kitchen.
   */
  merge?: boolean;
  /**
   * #750 (proposed): a manager's PIN allowed a price under the dish's floor. The proof was made
   * for `lineId` (the id the new line takes) at the instant of the line (`created_at`): the store
   * picks both before it asks for the proof. Ignored when the price is not under the floor.
   */
  priceApproval?: { authorizedBy: string; authorizationProof: string; lineId: string };
  /** #1930 (proposed): a dish not on the menu (`item.off_menu`): the name the waiter typed. */
  name?: string;
  /** #1930: a dish not on the menu: the station the waiter chose. Left out: the item's own. */
  stationId?: string | null;
  /** #1930: the location's `off_menu_pin_above` (centavos a unit). Left out: the default. */
  offMenuPinAbove?: number;
  /**
   * TM-2117: the id the new line takes, picked before a manager's proof is made for it (the
   * discount of a changed dish given again). `priceApproval.lineId` wins when both are given.
   */
  lineId?: string;
}

/**
 * TM-2117 (proposed, recommended default): the discount of a dish whose change moves its price,
 * given again on the new line. `authorizedBy` and its proof (made for the new line's id and
 * birth) when a manager allowed it; both null when the person may discount themselves.
 */
export interface Reapproval {
  authorizedBy: string | null;
  authorizationProof: string | null;
}

/** #1930: the default of `Location.off_menu_pin_above`: $300.00 a unit, with IVA. */
export const OFF_MENU_PIN_ABOVE = 30000;

export function requireOpen(order: Order): void {
  if (order.status !== 'open') {
    throw new PosError('order_not_open', `order ${order.folio} is ${order.status}`);
  }
}

function wholeQty(qty: number | undefined): number {
  const value = qty ?? 1;
  if (!Number.isSafeInteger(value) || value < 1 || value > MONEY_LIMITS.maxCount) {
    throw new PosError('invalid', 'a quantity is a whole number from 1');
  }
  return value;
}

export function textOrNull(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';
  if (text.length > 500) throw new PosError('invalid', 'the note is longer than 500 characters');
  return text === '' ? null : text;
}

function modifiersOf(input: LineInput): NonNullable<OrderLine['modifiers']> {
  const wanted = new Map<string, number>();
  for (const option of input.options ?? []) {
    const times = option.qty ?? 1;
    if (!Number.isSafeInteger(times) || times < 1 || times > MONEY_LIMITS.maxCount) {
      throw new PosError('invalid', 'a modifier is taken a whole number of times, from 1 up');
    }
    wanted.set(option.optionId, (wanted.get(option.optionId) ?? 0) + times);
  }
  const groups = (input.item.modifier_group_ids ?? [])
    .map((groupId) => input.groups?.find((group) => group.id === groupId))
    .filter((group): group is ModifierGroup => group !== undefined && group.is_active !== false);
  const modifiers: NonNullable<OrderLine['modifiers']> = [];
  for (const group of groups) {
    let taken = 0;
    const options = [...group.options].sort(
      (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name),
    );
    for (const option of options) {
      const times = wanted.get(option.id);
      if (times === undefined) continue;
      wanted.delete(option.id);
      if (option.is_active === false) {
        throw new PosError('modifier_unavailable', `"${option.name}" is no longer offered`);
      }
      taken += times;
      // #1725: an option made at another station than the one the dish goes to (a combo's drink
      // at Barra) carries that station, so its part goes there.
      const own = option.station_id ?? null;
      const dish = input.sentTo !== undefined ? input.sentTo : (input.item.station_id ?? null);
      modifiers.push({
        group_id: group.id,
        option_id: option.id,
        name: option.name,
        price_delta: option.price_delta ?? ZERO,
        qty: times,
        ...(own !== null && own !== dish ? { station_id: own } : {}),
      });
    }
    if (taken < (group.min_select ?? 0)) {
      throw new PosError('modifiers_required', `"${group.name}" needs a choice`);
    }
    if (taken > (group.max_select ?? 1)) {
      throw new PosError('modifiers_too_many', `"${group.name}" allows ${group.max_select ?? 1}`);
    }
  }
  if (wanted.size > 0) {
    throw new PosError('invalid', `not an option of this dish: ${[...wanted.keys()].join(', ')}`);
  }
  return modifiers;
}

/**
 * #2018: what the waiter picks to put the next dishes "al centro" (shared by the checks with no
 * payment, `placeNewDish`) instead of on one check: `LineInput.checkId`, and the Cuentas strip's
 * current pick.
 */
export const CENTER_PICK = 'centro';

/** A new dish goes to the first check of the split that is not paid yet (the first, if all are). */
export function firstCheck(order: Order): string {
  const inSplit = order.checks.filter((c) => c.in_split !== false).sort((a, b) => a.seq - b.seq);
  const first = inSplit.find((c) => c.status !== 'paid') ?? inSplit[0];
  if (first === undefined) throw new PosError('invalid', 'the order has no check');
  return first.id;
}

/**
 * #1289: in a split by seat a new dish with a seat goes on the check that holds that seat's
 * dishes (a seat the split has no check for yet goes where any new dish goes); otherwise, as
 * `firstCheck`.
 */
function seatOrFirstCheck(order: Order, seat: number | null | undefined): string {
  return seatCheck(order, seat) ?? firstCheck(order);
}

/**
 * #1369 item 3 (proposed, recommended default): in a split by seat a dish with no seat is shared
 * by every check of the split, so once a check is paid it would reopen. Such a dish is put only
 * on the unpaid checks: it takes the seat of the first unpaid check's dishes and counts whole
 * there. Before any payment (or with no seat to take) it stays shared. Returns the seat to store
 * and the check it goes on.
 *
 * #2018 (proposed, recommended default, waiter loop r103): a dish with no seat "al centro" (the
 * "Mesa" chip, or "Al centro" on the Cuentas strip: `picked` is `CENTER_PICK`) on a split by dish,
 * and any dish with no seat on a split by seat after a cobro, is shared by every check of the
 * split with no payment standing (`centerChecks`), its own check the first of them: never whole on
 * the check that happened to be lit, never on a paid one. With one such check left it goes there
 * whole (as before).
 */
export function placeNewDish(
  order: Order,
  seat: number | null | undefined,
  picked?: string | null,
): { seat: number | null; check_id: string; share_check_ids?: string[] } {
  if (seat == null && (order.split_mode === 'by_seat' || picked === CENTER_PICK)) {
    const center = centerChecks(order);
    const home = order.checks
      .filter((c) => center.includes(c.id))
      .sort((a, b) => a.seq - b.seq)[0]?.id;
    if (home !== undefined) return { seat: null, check_id: home, share_check_ids: center };
  }
  // #1737: in a split by dish the dish goes on the check the waiter picked, else on the one the
  // Cuentas strip lights (`activeCheck.ts`).
  const check_id =
    order.split_mode === 'by_item'
      ? (newDishCheck(order, picked) ?? firstCheck(order))
      : seatOrFirstCheck(order, seat);
  if (seat != null) return { seat: wholeQty(seat), check_id };
  const anyPaid = order.checks.some((c) => c.in_split !== false && c.status === 'paid');
  if (order.split_mode !== 'by_seat' || !anyPaid) return { seat: null, check_id };
  const unpaid = order.checks
    .filter((c) => c.in_split !== false && c.status !== 'paid')
    .sort((a, b) => a.seq - b.seq);
  for (const check of unpaid) {
    const seats = (order.lines ?? [])
      .filter((l) => l.check_id === check.id && counts(l))
      .flatMap((l) => (l.seat == null ? [] : [l.seat]));
    if (seats.length > 0) return { seat: Math.min(...seats), check_id: check.id };
  }
  return { seat: null, check_id };
}

/**
 * #1289: in a split by seat, the check that holds `seat`'s dishes; undefined when the order is
 * not split by seat, the dish has no seat, or the split has no check for that seat yet.
 */
export function seatCheck(order: Order, seat: number | null | undefined): string | undefined {
  if (order.split_mode !== 'by_seat' || seat == null) return undefined;
  return (order.lines ?? []).find(
    (line) => line.seat === seat && line.void == null && line.superseded_by == null,
  )?.check_id;
}

/** A weight is held to the gram, between 1 g and a tonne (contract 5.1, the 1 g floor). */
const WEIGHT_TEXT = /^(\d{1,4})(?:\.(\d{1,3}))?$/;

/**
 * The weight of a dish sold by weight, as the line's `qty`: kilos with three decimals ("2.000"),
 * so a weight never reads as a count of pieces. Text only, never a float.
 */
export function weightQty(item: MenuItem, weightKg: string | undefined): DecimalString {
  if (weightKg === undefined) {
    throw new PosError('weight_required', `"${item.name}" is sold by weight`);
  }
  const match = WEIGHT_TEXT.exec(weightKg.trim());
  if (match === null) throw new PosError('weight_invalid', `not a weight in kilos: ${weightKg}`);
  const grams = BigInt((match[1] ?? '0') + (match[2] ?? '').padEnd(3, '0'));
  if (grams < 1n || grams > 1_000_000n) {
    throw new PosError('weight_invalid', 'a weight is from 0.001 to 1000 kilos');
  }
  if (item.min_weight_kg != null) {
    const [whole = '0', part = ''] = String(item.min_weight_kg).split('.');
    // Finer than a gram: the next gram up is the least that is enough.
    const minimum =
      BigInt(whole + part.slice(0, 3).padEnd(3, '0')) + (/[1-9]/.test(part.slice(3)) ? 1n : 0n);
    if (grams < minimum) {
      throw new PosError(
        'weight_too_small',
        `"${item.name}" is sold from ${item.min_weight_kg} kg`,
      );
    }
  }
  const text = grams.toString().padStart(4, '0');
  return `${text.slice(0, -3)}.${text.slice(-3)}` as DecimalString;
}

/** The least an open price may be, in centavos (1 peso; the server's `OPEN_PRICE_FLOOR`). */
export const OPEN_PRICE_FLOOR = 100;

/**
 * The open price a waiter typed, in whole centavos above zero and not under the dish's own floor
 * (`min_price`, #750, proposed), unless a manager's approval comes with it. The server holds a
 * lower one without a proven approval too and never refuses the sale.
 * #788 (proposed): under 1 peso (`OPEN_PRICE_FLOOR`, the server's plain floor) no dish takes a
 * price, with or without a PIN: a manager's PIN allows only a price under a floor the dish has.
 */
function openPriceOf(input: LineInput, extras: number): Centavos {
  const { item, unitPrice } = input;
  if (unitPrice === undefined) throw new PosError('price_required', `"${item.name}" needs a price`);
  if (!Number.isSafeInteger(unitPrice) || unitPrice < 1) {
    throw new PosError('price_invalid', 'a price is whole centavos above zero');
  }
  const own = item.min_price ?? null;
  if (unitPrice < OPEN_PRICE_FLOOR) {
    throw new PosError('price_too_low', `"${item.name}" is sold from ${OPEN_PRICE_FLOOR} centavos`);
  }
  // #796 (proposed): the server holds the net unit price (money-off options taken off) under the
  // dish's floor too, so the floor is on the price and on the net. A PIN lifts the dish's own
  // floor down to 1 peso; with none of its own there is nothing to lift.
  if (
    own !== null &&
    (unitPrice < own || unitPrice + extras < own) &&
    input.priceApproval === undefined
  ) {
    throw new PosError('price_too_low', `"${item.name}" is sold from ${own} centavos`);
  }
  return unitPrice as Centavos;
}

function lineOf(
  input: LineInput,
  order: Order,
  actor: Actor,
  alreadyOrdered: boolean,
  /** TM-2277: a new version of a dish keeps the kind the dish was rung with. */
  keptKind?: OrderLine['kind'],
): OrderLine {
  const { item } = input;
  const byWeight = item.sold_by_weight === true;
  if (!byWeight && input.weightKg !== undefined) {
    throw new PosError('invalid', `"${item.name}" is not sold by weight`);
  }
  const modifiers = modifiersOf(input);
  const extras = modifiers.reduce((sum, m) => sum + (m.price_delta ?? 0) * (m.qty ?? 1), 0);
  // A dish that is not open price sells at the menu's price whatever else was passed.
  // #1930: a dish not on the menu is typed whole: its name, its price (an open price), its station.
  const offMenu = item.off_menu === true;
  const typedName = offMenu ? (input.name?.trim() ?? '') : '';
  if (offMenu && typedName === '') {
    throw new PosError('name_required', 'a dish not on the menu needs its name');
  }
  const openPriced = item.open_price === true || offMenu;
  const price = openPriced ? openPriceOf(input, extras) : item.price;
  const pinAbove = input.offMenuPinAbove ?? OFF_MENU_PIN_ABOVE;
  if (offMenu && price > pinAbove && input.priceApproval === undefined) {
    throw new PosError('price_needs_manager', `a price above ${pinAbove} needs a manager's PIN`);
  }
  const qty = byWeight
    ? weightQty(item, input.weightKg)
    : (String(wholeQty(input.qty)) as DecimalString);
  // What is already on the order may be kept or reduced after the dish ran out.
  // #2131: a dish the owner archived is gone for good, not sold out (that one may come back).
  if (!alreadyOrdered && item.is_active === false) {
    throw new PosError('item_archived', `"${item.name}" is no longer on the menu`);
  }
  // #1930: a dish not on the menu cannot be sold out (a stray mark never blocks it).
  if (!alreadyOrdered && !offMenu && item.is_available === false) {
    throw new PosError('item_unavailable', `"${item.name}" cannot be sold right now`);
  }
  // #796 (proposed): what the line charges, with its options, is at least 1 peso: the server
  // holds a line under it, approved or not.
  if (
    openPriced &&
    lineGross({ qty, price, modifiers, tax_rate: item.tax_rate } as OrderLine) < OPEN_PRICE_FLOOR
  ) {
    throw new PosError(
      'charge_too_low',
      `"${item.name}" would charge under ${OPEN_PRICE_FLOOR} centavos`,
    );
  }
  const approval = input.priceApproval;
  const approved =
    approval !== undefined &&
    (offMenu
      ? price > pinAbove
      : item.open_price === true &&
        item.min_price != null &&
        price >= OPEN_PRICE_FLOOR &&
        (price < item.min_price || price + extras < item.min_price));
  const placed = placeNewDish(order, input.seat, input.checkId);
  const createdAt = instantOf(actor.now);
  return {
    id: approval?.lineId ?? input.lineId ?? uuidv7(actor.now),
    menu_item_id: item.id,
    name: offMenu ? typedName : item.name,
    short_name: offMenu ? null : (item.short_name ?? null),
    // Kept like the name and price: the menu may change, the line must still read as sold (#760).
    sold_by_weight: byWeight,
    // TM-2277: the menu item's kind when rung decides "Solo comida" / "Solo bebidas"; a line
    // never changes kind after (the server holds one that is not the menu's).
    // TODO: #2250 off-menu line kind for group discounts (proposed: treat as its own kind)
    kind: keptKind ?? item.kind,
    qty,
    price,
    price_approval: approved
      ? {
          at: instantOf(actor.now),
          authorized_by: approval.authorizedBy,
          authorization_proof: approval.authorizationProof,
        }
      : null,
    tax_rate: item.tax_rate,
    modifiers,
    note: textOrNull(input.note),
    ...(input.allergy == null ? {} : { allergy: allergyOf(input.allergy) }),
    ...placed,
    station_id: offMenu ? (input.stationId ?? item.station_id ?? null) : (item.station_id ?? null),
    created_at: createdAt,
    created_by: actor.by,
    device_id: actor.deviceId,
    sent_at: null,
    void: null,
    discount: null,
    replaces_line_id: null,
    superseded_by: null,
    // #2018: a dish shared al centro is a share set with the line (contract client rule 5.3.5).
    changed_at: { check: placed.share_check_ids === undefined ? null : createdAt, discount: null },
    amounts: { gross: ZERO, discount: ZERO, net: ZERO, tax: ZERO },
  };
}

const counts = (line: OrderLine): boolean => line.void == null && line.superseded_by == null;

/** Two lines that are the very same dish (a tap joins them); TM-2129 joins repriced ones too. */
export function sameThing(a: OrderLine, b: OrderLine): boolean {
  const mine = a.modifiers ?? [];
  const theirs = b.modifiers ?? [];
  return (
    a.menu_item_id === b.menu_item_id &&
    a.price === b.price &&
    a.tax_rate === b.tax_rate &&
    a.check_id === b.check_id &&
    // #1618: a tap never joins a dish some checks share.
    (a.share_check_ids ?? []).length === 0 &&
    (b.share_check_ids ?? []).length === 0 &&
    (a.note ?? null) === (b.note ?? null) &&
    sameAllergy(a.allergy, b.allergy) &&
    (a.seat ?? null) === (b.seat ?? null) &&
    a.discount == null &&
    mine.length === theirs.length &&
    mine.every((m, i) => {
      const other = theirs.at(i);
      return (
        other?.option_id === m.option_id &&
        (other.price_delta ?? ZERO) === (m.price_delta ?? ZERO) &&
        (other.qty ?? 1) === (m.qty ?? 1)
      );
    })
  );
}

function put(
  order: Order,
  input: LineInput,
  actor: Actor,
  replaced: OrderLine | null,
  reapproval?: Reapproval,
): Order {
  const sameDish = replaced !== null && replaced.menu_item_id === input.item.id;
  const added = lineOf(input, order, actor, sameDish, sameDish ? replaced.kind : undefined);
  let replaces = replaced;
  // A weight is its own line: two weighings are not one count.
  // A line with a manager's approval stays its own: the proof is for that line alone.
  if (
    replaces === null &&
    input.merge === true &&
    // #1930: a dish not on the menu is its own line: two can share a price and be different.
    input.item.off_menu !== true &&
    added.price_approval == null &&
    /^\d+$/.test(added.qty)
  ) {
    const same = (order.lines ?? []).filter(
      (line) =>
        counts(line) &&
        line.sent_at == null &&
        // #1714: a dish "En espera" waits on its own; the same dish tapped again goes now.
        line.held !== true &&
        /^\d+$/.test(line.qty) &&
        sameThing(line, added),
    );
    const twin = same.at(-1);
    // Past the contract's count limit the tap stays a line of its own.
    if (
      twin !== undefined &&
      BigInt(twin.qty) + BigInt(added.qty) <= BigInt(MONEY_LIMITS.maxCount)
    ) {
      added.qty = String(BigInt(twin.qty) + BigInt(added.qty)) as DecimalString;
      replaces = twin;
    }
  }
  if (replaces !== null) {
    added.replaces_line_id = replaces.id;
    // In a split the new version stays on the check of the dish it replaces (#172).
    added.check_id = replaces.check_id;
    // #1618: a dish some checks share stays shared by them when it is edited.
    if ((replaces.share_check_ids ?? []).length > 0) {
      added.share_check_ids = [...(replaces.share_check_ids ?? [])];
    } else if (added.share_check_ids !== undefined) {
      // #2018: an edited dish stays where it was, so the share "al centro" gives a new dish is not
      // for the dish it replaces.
      delete added.share_check_ids;
      added.changed_at = { ...added.changed_at, check: null };
    }
    // #1369: a shared dish that is only edited stays shared (it was placed when it was added).
    if (replaces.seat == null && input.seat == null) added.seat = null;
    // #1289: in a split by seat a dish moved to another seat is billed to that seat's check.
    if (order.split_mode === 'by_seat' && added.seat !== replaces.seat) {
      added.check_id = seatOrFirstCheck(order, added.seat);
      added.share_check_ids = [];
    }
    // The family counts its newest line: the change must be newer than the line it replaces,
    // whatever this clock says (a tablet whose clock ran ahead made that line).
    const before = Date.parse(replaces.created_at);
    if (before >= Date.parse(added.created_at)) added.created_at = instantOf(before + 1);
    if (replaces.discount != null) {
      const carried = carriedDiscount(replaces, added, actor.by, reapproval);
      added.discount = carried.discount;
      added.changed_at = { ...added.changed_at, discount: carried.at };
    }
    // #1714: a dish "En espera" that is changed (another count, options, note) stays held; the
    // new line's hold is new, so its clock is its own birth.
    if (replaces.held === true && replaces.sent_at == null) {
      added.held = true;
      added.changed_at = { ...added.changed_at, hold: added.created_at };
    }
  }
  const result = saved(order, added.created_at, { lines: [...(order.lines ?? []), added] });
  // #2018: a dish shared al centro in a split by dish is held to the same rule.
  if (order.split_mode === 'by_seat' || (added.share_check_ids ?? []).length > 0) {
    refusePaidMoved(order, result, added);
  }
  return result;
}

/**
 * TM-2117: whether a changed dish charges what the version it replaces did: the same dish, count
 * and gross (a note, a seat, an extra of the same price). Its discount then goes with it as it
 * was; the server holds the same rule (`tamal_pos_core.identity`).
 */
export function chargesTheSame(
  before: Pick<OrderLine, 'menu_item_id' | 'qty' | 'price' | 'modifiers'>,
  after: Pick<OrderLine, 'menu_item_id' | 'qty' | 'price' | 'modifiers'>,
): boolean {
  const gross = (line: typeof before) => lineGross({ ...line, tax_rate: '0' } as OrderLine);
  return (
    before.menu_item_id === after.menu_item_id &&
    Number(before.qty) === Number(after.qty) &&
    gross(before) === gross(after)
  );
}

/**
 * TM-2117 (proposed, recommended default, revising decision 4 of "Discounts and courtesies"): a
 * changed dish that charges the same keeps the very discount, with its proof and its clock. One
 * whose price moves gets the same kind, value, reason and note again, given by the person who
 * changed it at the new line's birth and allowed by `reapproval` (a manager's proof for the new
 * line, or nobody when the person may discount); without it the change is refused
 * (`line_discounted`), so no line carries a discount nobody proved for it.
 */
function carriedDiscount(
  replaced: OrderLine,
  added: OrderLine,
  by: string,
  reapproval: Reapproval | undefined,
): { discount: Discount; at: string | null } {
  const was = replaced.discount;
  if (was == null) throw new PosError('invalid', 'no discount to carry');
  if (chargesTheSame(replaced, added)) {
    return { discount: was, at: replaced.changed_at?.discount ?? was.at };
  }
  if (reapproval === undefined) {
    throw new PosError('line_discounted', `"${replaced.name}" changes price: its discount again`);
  }
  if ((reapproval.authorizedBy ?? '') !== '' && (reapproval.authorizationProof ?? '') === '') {
    throw new PosError('authorization_needed', 'the manager allowed it without a proof');
  }
  if (was.kind === 'amount' && (was.amount ?? 0) > lineGross(added)) {
    throw new PosError('discount_over_price', 'the amount is more than the new price');
  }
  requireFewerUnits(added, was.qty ?? undefined);
  const at = added.created_at;
  return {
    discount: {
      ...was,
      at,
      by,
      authorized_by: reapproval.authorizedBy,
      authorization_proof: reapproval.authorizationProof,
    },
    at,
  };
}

/**
 * #1369: in a split by seat a change never moves what a paid check cost; it is refused, never
 * reopened. A dish on a paid check, or a shared dish (spread over every check), would give it
 * something to pay again; an order-wide discount is spread over every dish, so any dish added
 * moves each check's share of it.
 */
function refusePaidMoved(order: Order, result: Order, added: OrderLine): void {
  const paid = order.checks.filter((c) => c.status === 'paid');
  const moved = paid.some(
    (c) => result.checks.find((r) => r.id === c.id)?.totals.total !== c.totals.total,
  );
  if (!moved) return;
  if (added.seat == null || paid.some((c) => c.id === added.check_id)) {
    throw new PosError('check_paid_reopen', 'the change would reopen a check that is paid');
  }
  throw new PosError('check_paid_discount', 'the order discount would move a paid check');
}

/** Adds one line. A merged tap replaces the unsent line it joins. */
export function addLine(order: Order, input: LineInput, actor: Actor): Order {
  requireOpen(order);
  return put(order, input, actor, null);
}

export function findLine(order: Order, lineId: string): OrderLine {
  const line = order.lines?.find((each) => each.id === lineId);
  if (line === undefined) throw new PosError('not_found', `line ${lineId} is not in the order`);
  return line;
}

const REASON_CODE = /^[a-z0-9_]{1,60}$/;
const NOTE_MAX = 500;

/**
 * #1597 (proposed, recommended default "rehacer-libre"): "Rehacer" on a sent dish, a fact added by
 * id: a `line_remade` event naming the line and the station whose ticket says REHACER, with what
 * changes (`note`) and an optional quick reason. No manager's PIN, no amount changes, and a paid
 * check stays closed (the caller saves it without closing or reopening anything). The server
 * writes its cost (`waste_cost`); a device never does.
 */
// TODO: #1604 a quantity on a remake (part of a line), costed on that quantity.
export function recordRemake(
  order: Order,
  lineId: string,
  input: {
    note: string | null;
    reasonCode: string | null;
    stationId: string | null;
    /** #1673: the earlier remake of the dish this one comes after (`replacesFor`); null: none. */
    replaces?: string | null;
  },
  actor: Actor,
): Order {
  if (order.status === 'cancelled') {
    throw new PosError('order_cancelled', 'a cancelled order cannot be remade');
  }
  const line = findLine(order, lineId);
  if (line.void != null || line.superseded_by != null) {
    throw new PosError('line_voided', `"${line.name}" is no longer on the order`);
  }
  if (line.sent_at == null) {
    throw new PosError('line_not_sent', `"${line.name}" was not sent: change it before sending`);
  }
  const note = input.note?.trim() ?? '';
  if (note.length > NOTE_MAX) throw new PosError('invalid', 'the change is too long');
  if (input.reasonCode !== null && !REASON_CODE.test(input.reasonCode)) {
    throw new PosError('invalid', 'unknown reason');
  }
  const at = instantOf(actor.now);
  const data = {
    line_id: line.id,
    ...(input.stationId === null ? {} : { station_id: input.stationId }),
    ...(input.replaces == null ? {} : { replaces: input.replaces }),
  };
  const event: OrderEvent = {
    ...eventOf('line_remade', actor, at, data),
    note: note === '' ? null : note,
    reason_code: input.reasonCode,
  };
  return saved(order, at, {}, [event]);
}

function requireChangeable(line: OrderLine): void {
  if (line.void != null)
    throw new PosError('line_voided', `"${line.name}" is no longer on the order`);
  if (line.superseded_by != null) {
    throw new PosError(
      'line_voided',
      `"${line.name}" was already changed: use the line that counts`,
    );
  }
  if (line.sent_at != null) {
    throw new PosError('line_sent', `"${line.name}" was already sent: void it, with a reason`);
  }
}

/**
 * The lines of one station received (contract 5.1: `sent_at` is set once, the earliest stands;
 * the `sent` event is added by id). Only lines that count and were not sent are marked; a send
 * with nothing left to mark returns the order it was given. Nothing else of a line changes.
 *
 * `roundId` (#1261) is the id of the "Enviar" that sends them, made once per tap so the lines of
 * every station of one tap share it; it is stamped with `sent_at` and set once. A function says
 * it line by line (a line a station could not confirm keeps the round of the tap that tried it);
 * a line it has no answer for, and a call with no id at all, is a round of its own.
 */
export function sendLines(
  order: Order,
  lineIds: readonly string[],
  stationId: string | null,
  actor: Actor,
  roundId?: string | ((lineId: string) => string | undefined),
): Order {
  // A paid, closed order may still owe the kitchen a ticket (a counter pays first).
  if (order.status !== 'closed') requireOpen(order);
  const wanted = new Set(lineIds);
  // #1725: a combo's part at another station (its drink at Barra) is sent on its own: the line
  // keeps the `sent_at` and round of its first part, and this station's `sent` names it too.
  const marked = (order.lines ?? []).filter(
    (line) =>
      wanted.has(line.id) &&
      counts(line) &&
      (line.sent_at == null || (stationId !== null && !partSent(order, line, stationId))),
  );
  if (marked.length === 0) return order;
  const at = instantOf(actor.now);
  const ids = new Set(marked.filter((line) => line.sent_at == null).map((line) => line.id));
  const own = uuidv7(actor.now);
  const roundOf = (lineId: string): string =>
    (typeof roundId === 'function' ? roundId(lineId) : roundId) ?? own;
  const event: OrderEvent = {
    id: uuidv7(actor.now),
    kind: 'sent',
    at,
    by: actor.by,
    authorized_by: null,
    device_id: actor.deviceId,
    reason_code: null,
    note: null,
    data: {
      ...(stationId === null ? {} : { station_id: stationId }),
      line_ids: marked.map((line) => line.id),
    },
  };
  return saved(
    order,
    at,
    {
      lines: (order.lines ?? []).map((l) =>
        ids.has(l.id) ? { ...l, sent_at: at, round_id: roundOf(l.id) } : l,
      ),
    },
    [event],
  );
}

export function eventOf(
  kind: OrderEvent['kind'],
  actor: Actor,
  at: string,
  data: OrderEvent['data'] = {},
): OrderEvent {
  return {
    id: uuidv7(actor.now),
    kind,
    at,
    by: actor.by,
    authorized_by: null,
    device_id: actor.deviceId,
    reason_code: null,
    note: null,
    data,
  };
}

/**
 * True when this device made the latest close: a close that arrived by sync was printed
 * elsewhere, and after a reopen another tablet may have closed it again (#727). The latest is by
 * time, then by id (ids are time-ordered), never by the list's order: events arrive in any order.
 */
export function closedOnDevice(order: Order, deviceId: string | undefined): boolean {
  if (order.status !== 'closed' || deviceId === undefined) return false;
  // Times are read as instants: the contract allows any offset and any fraction of a second.
  // TODO: #803 this trusts each tablet's clock: a tablet minutes behind another that closed
  // first does not print its own close; recording the close on the screen that made it would not.
  let latest: OrderEvent | null = null;
  for (const e of order.events ?? []) {
    if (e.kind !== 'closed') continue;
    const later =
      latest === null ||
      Date.parse(e.at) > Date.parse(latest.at) ||
      (Date.parse(e.at) === Date.parse(latest.at) && e.id > latest.id);
    if (later) latest = e;
  }
  return latest?.device_id === deviceId;
}

/** A check of a split that has nothing on it (its dishes were taken off) owes nothing and blocks nothing. */
const emptyCheck = (check: Order['checks'][number]): boolean =>
  check.totals.total === 0 && check.totals.paid === 0;

/** An open order with a standing payment, every check of the split paid and nothing due. */
export function isPaidInFull(order: Order): boolean {
  if (order.status !== 'open') return false;
  const checks = order.checks.filter((check) => check.in_split !== false);
  const net = netDues(order);
  const standing = (order.payments ?? []).some((p) => p.reversal == null);
  if (
    !standing ||
    checks.length === 0 ||
    // #1054: a check the credit of a dropped check covers needs no payment of its own.
    checks.some(
      (check) => check.status !== 'paid' && !emptyCheck(check) && (net.get(check.id) ?? 0) > 0,
    )
  ) {
    return false;
  }
  return order.totals.due <= 0;
}

/**
 * Closes an open order whose every check of the split is paid (contract 5.5 rule 3: `closed_at`
 * is set once, the earliest stands; a `closed` event is added by id). An order with something
 * still due, or with no payment at all, is returned as it was. The amounts decide, never the
 * screen: `saved` computed each check's status from the payments.
 */
export function closeIfPaid(order: Order, actor: Actor): Order {
  if (!isPaidInFull(order)) return order;
  // A guest paying by QR (#880): the payment is in the order before the provider confirms the
  // capture, and one who has not paid yet may still. Closing now would leave a failed capture's
  // reversal, or a second payment, on a closed order nobody sees. A check paid twice waits for
  // a manager's refund.
  if (activeQrCheckouts(order, actor.now).length > 0 || isOverpaid(order)) return order;
  const at = instantOf(actor.now);
  // A check closed again after a reopen keeps its first close time (contract 5.5: the earliest
  // stands), so the tablet already says what the server will.
  return saved(order, at, { status: 'closed', closed_at: order.closed_at ?? at }, [
    eventOf('closed', actor, at),
  ]);
}

/** True when an open order is paid in full and nothing is due: "close it again" has a result. */
export function canCloseAgain(order: Order, actor: Actor): boolean {
  return order.status === 'open' && closeIfPaid(order, actor) !== order;
}

/** What reopening a closed check records: why, who allowed it and the proof of that PIN. */
export interface ReopenInput {
  /** The id of the `reopened` event: the proof is made for exactly this event (contract 5.7). */
  eventId: string;
  reasonCode: string;
  note?: string | null;
  authorizedBy: string;
  authorizationProof: string;
}

/**
 * Reopens a closed check (`pos.reopen`: a manager typed their PIN). The payments stay; the
 * order is open again, counted once more in `reopen_count`, with a `reopened` event that names
 * the person who asked, the manager, the reason and the proof.
 */
export function reopenOrder(order: Order, input: ReopenInput, actor: Actor): Order {
  requireClosed(order);
  if (input.authorizedBy === '' || input.authorizationProof === '') {
    throw new PosError(
      'authorization_needed',
      'authorization needed: a manager must allow this reopen with their PIN',
    );
  }
  if (input.reasonCode === '') throw new PosError('reason_needed', 'a reopen needs a reason');
  const at = instantOf(actor.now);
  const cycle = reopenCycle(order);
  const event: OrderEvent = {
    // #1090: the cycle this reopen starts; the manager's proof signs it.
    ...eventOf('reopened', actor, at, { cycle }),
    id: input.eventId,
    authorized_by: input.authorizedBy,
    authorization_proof: input.authorizationProof,
    reason_code: input.reasonCode,
    note: textOrNull(input.note),
  };
  return saved(order, at, { status: 'open', reopen_count: cycle }, [event]);
}

/**
 * The cycle (contract v0.57.0, #1090) a `cancelled` event of `order` ends: its `reopen_count`
 * now. The manager's PIN proof signs it, so the server counts that cancel for this cycle only.
 */
export function cancelCycle(order: Order): number {
  return order.reopen_count ?? 0;
}

/** The cycle a `reopened` event of `order` starts: one more than its `reopen_count` now. */
export function reopenCycle(order: Order): number {
  return cancelCycle(order) + 1;
}

/** What cancelling a whole order records (#168). The manager is left out when nothing came of it. */
export interface CancelInput {
  /** The id of the `cancelled` event: a manager's proof is made for exactly this event. */
  eventId: string;
  reasonCode: string;
  note?: string | null;
  authorizedBy: string;
  authorizationProof: string;
  /**
   * #1922 (proposed, "liberar-mesa"): the tablet frees the table of a bill nothing came of and no
   * dish is left on (`release.ts`): the event says so in `data.released`, so the server can tell
   * a dish another tablet added meanwhile from one a person's cancel left on the bill.
   */
  released?: true;
}

/**
 * True when no station got a dish of the order and nobody paid (a payment later reversed
 * counts): cancelling it takes nothing back and needs no manager (contract 5.7). A `sent`
 * event counts as something sent, as the server reads it (#1090).
 */
export function cameToNothing(order: Order): boolean {
  return (
    (order.payments ?? []).length === 0 &&
    (order.lines ?? []).every((l) => l.sent_at == null) &&
    (order.events ?? []).every((e) => e.kind !== 'sent')
  );
}

/**
 * Cancels a whole open order (#168). The dishes and payments stay on it as they were; the
 * order is cancelled, with a `cancelled` event that names who, the manager, the reason and
 * the proof. An order with a payment that stands is refused: reverse the payment first.
 */
export function cancelOrder(order: Order, input: CancelInput, actor: Actor): Order {
  requireOpen(order);
  if ((order.payments ?? []).some((p) => p.reversal == null)) {
    throw new PosError(
      'order_has_payments',
      `order ${order.folio} has a payment: reverse it first`,
    );
  }
  if (activeQrCheckouts(order, actor.now).length > 0) {
    throw new PosError('qr_in_progress', `order ${order.folio} has a guest paying by QR`);
  }
  const needsManager = !cameToNothing(order);
  if (needsManager && (input.authorizedBy === '' || input.authorizationProof === '')) {
    throw new PosError(
      'authorization_needed',
      'authorization needed: a manager must allow this cancel with their PIN',
    );
  }
  if (input.reasonCode === '') throw new PosError('reason_needed', 'a cancel needs a reason');
  const at = instantOf(actor.now);
  const event: OrderEvent = {
    // #1090: the cycle this cancel ends; a manager's proof signs it.
    ...eventOf('cancelled', actor, at, {
      cycle: cancelCycle(order),
      ...(input.released === true ? { released: true } : {}),
    }),
    id: input.eventId,
    ...(needsManager
      ? { authorized_by: input.authorizedBy, authorization_proof: input.authorizationProof }
      : {}),
    reason_code: input.reasonCode,
    note: textOrNull(input.note),
  };
  return saved(order, at, { status: 'cancelled', cancelled_at: at }, [event]);
}

/**
 * #1994 round 1: the bill holds a live dish nobody sent (held "En espera" or not): it was never
 * cooked, so "Se fue sin pagar" waits until it is sent or taken off.
 */
export function hasUnsentDish(order: Order): boolean {
  return (order.lines ?? []).some(
    (l) => l.sent_at == null && l.void == null && l.superseded_by == null,
  );
}

/** The longest note of a "Se fue sin pagar" (#1994). */
export const WALKOUT_NOTE_MAX = 200;

/** What "Se fue sin pagar" records (#1994): the manager who allowed it, the proof, a note. */
export interface WalkoutInput {
  /** The id of the `walked_out` event: the manager's proof is made for exactly this event. */
  eventId: string;
  authorizedBy: string;
  authorizationProof: string;
  note?: string | null;
}

/**
 * #1994 (proposed, recommended default "fuga-gerente", waiter loop r98): "Se fue sin pagar". The
 * guest left and the rest of an open bill will never be paid. With a manager's PIN, every time,
 * the bill closes (a `closed` event, `closed_at`; the earliest close stands) and a `walked_out`
 * event at the same instant names its cycle and what it still owed (`totals.due`). The payments
 * taken stay as they were, and stay sales; the unpaid rest is no sale (`walkout.ts`) and is
 * never charged to the waiter. Refused with nothing owed or while a guest pays by QR.
 */
export function walkOut(order: Order, input: WalkoutInput, actor: Actor): Order {
  requireOpen(order);
  if (activeQrCheckouts(order, actor.now).length > 0) {
    throw new PosError('qr_in_progress', `order ${order.folio} has a guest paying by QR`);
  }
  if (order.totals.due <= 0) {
    throw new PosError('nothing_due', `order ${order.folio} owes nothing`);
  }
  if (hasUnsentDish(order)) {
    throw new PosError('walkout_unsent', `order ${order.folio} has a dish not sent`);
  }
  if (input.authorizedBy === '' || input.authorizationProof === '') {
    throw new PosError(
      'authorization_needed',
      'authorization needed: a manager must allow this with their PIN',
    );
  }
  const note = textOrNull(input.note);
  if (note !== null && note.length > WALKOUT_NOTE_MAX) {
    throw new PosError('invalid', `the note is longer than ${WALKOUT_NOTE_MAX} characters`);
  }
  const at = instantOf(actor.now);
  const walked: OrderEvent = {
    // the cycle the bill is in (a manager's proof signs it, like a cancel's) and what it owed
    ...eventOf('walked_out', actor, at, { cycle: cancelCycle(order), amount: order.totals.due }),
    id: input.eventId,
    authorized_by: input.authorizedBy,
    authorization_proof: input.authorizationProof,
    note,
  };
  return saved(order, at, { status: 'closed', closed_at: order.closed_at ?? at }, [
    eventOf('closed', actor, at),
    walked,
  ]);
}

/**
 * Records that a customer document came out: the bill of an open order (`precheck_printed`), the
 * receipt of a closed one (`receipt_printed` the first time, `reprinted` for each copy after).
 */
export function recordPrint(
  order: Order,
  document: 'bill' | 'receipt',
  actor: Actor,
  /** A bill of one check of a split (#172). */
  checkId?: string,
  /** TM-2303: the total the paper showed, when the order moved while it printed. */
  printedTotal?: number,
): Order {
  const at = instantOf(actor.now);
  if (document === 'bill') {
    // A pull may have closed the order while the paper came out: nothing to record then.
    if (order.status !== 'open') return order;
    return saved(order, at, {}, [
      eventOf('precheck_printed', actor, at, {
        ticket: 'precheck',
        // TM-2303: what the bill came to, so a later change to the total is seen.
        total: printedTotal ?? order.totals.total,
        ...(checkId === undefined ? {} : { check_id: checkId }),
      }),
    ]);
  }
  requireClosed(order);
  const first = !(order.events ?? []).some((event) => event.kind === 'receipt_printed');
  return saved(order, at, {}, [
    eventOf(first ? 'receipt_printed' : 'reprinted', actor, at, { ticket: 'receipt' }),
  ]);
}

/**
 * A copy of a kitchen ticket came out on request (#166, `reprinted`, contract 5.6): the station
 * and lines it was for. No line is marked sent by it.
 */
export function recordKitchenReprint(
  order: Order,
  ticket: {
    station_id: string;
    line_ids: string[];
    /** #1036: a cancellation ticket. */ void?: true;
  },
  actor: Actor,
): Order {
  const at = instantOf(actor.now);
  return saved(order, at, {}, [eventOf('reprinted', actor, at, { ticket: 'kitchen', ...ticket })]);
}

/**
 * A kitchen ticket that did not come out at its own printer was printed on another one (#1038,
 * `print_rerouted`, contract 5.6): the station, its lines, the printer it went to and the one it
 * should have gone to (a printer's name is the device's own text).
 */
export function recordKitchenReroute(
  order: Order,
  ticket: { station_id: string; line_ids: string[]; printer: string; from_printer?: string },
  actor: Actor,
): Order {
  const at = instantOf(actor.now);
  return saved(order, at, {}, [
    eventOf('print_rerouted', actor, at, { ticket: 'kitchen', ...ticket }),
  ]);
}

/**
 * The stations whose cancellation ticket did not come out for these voided lines (#1036): the
 * `print_failed` events that name one of the lines and came after its void.
 */
export function failedVoidStations(order: Order, lineIds: readonly string[]): string[] {
  const wanted = new Set(lineIds);
  const voidAt = new Map(
    (order.lines ?? []).filter((l) => l.void != null).map((l) => [l.id, l.void?.at ?? ''] as const),
  );
  // The latest copy of each station decides: a good copy after a failure clears it.
  const latest = new Map<string, { at: string; failed: boolean }>();
  for (const event of order.events ?? []) {
    const failed = event.kind === 'print_failed';
    const copy = event.kind === 'reprinted' && event.data?.void === true;
    if (!failed && !copy) continue;
    if (typeof event.data?.station_id !== 'string') continue;
    const ids = Array.isArray(event.data.line_ids) ? (event.data.line_ids as string[]) : [];
    if (!ids.some((lineId) => wanted.has(lineId) && event.at >= (voidAt.get(lineId) ?? '￿'))) {
      continue;
    }
    const seen = latest.get(event.data.station_id);
    if (seen === undefined || event.at >= seen.at) {
      latest.set(event.data.station_id, { at: event.at, failed });
    }
  }
  return [...latest].filter(([, v]) => v.failed).map(([stationId]) => stationId);
}

/**
 * The dishes a cancelled order's `cancelled` event voided with it (#1036): the cancel gives its
 * dishes' voids the same instant as its own event, so a dish another tablet voided a moment
 * before (and this tablet had not seen) is not counted.
 */
export function cancelVoidedLineIds(order: Order): string[] {
  const event = [...(order.events ?? [])].reverse().find((e) => e.kind === 'cancelled');
  if (event === undefined) return [];
  return (order.lines ?? [])
    .filter((l) => l.void?.at === event.at && l.void.reason_code !== 'not_sent')
    .map((l) => l.id);
}

/**
 * A ticket that did not come out is part of the order's trail (`print_failed`, contract 5.6),
 * on an order in any status. `ticket` says which one; a kitchen ticket also says its station
 * and lines. The order is otherwise untouched: a failed print never changes a sale or a close.
 */
export function recordPrintFailed(
  order: Order,
  ticket: {
    ticket: 'kitchen' | 'precheck' | 'receipt';
    station_id?: string;
    line_ids?: string[];
    /** #1130: Enviar marked these lines sent although no ticket came out. */
    sent_anyway?: true;
    /** #1597: the REHACER ticket of this remake (`line_remade` event) did not come out. */
    remake_id?: string;
    /** #1811: the ticket of this move ("Pasar a…", `kitchen_moved` event) did not come out. */
    move_id?: string;
  },
  reason: string,
  actor: Actor,
): Order {
  const at = instantOf(actor.now);
  return saved(order, at, {}, [eventOf('print_failed', actor, at, { ...ticket, reason })]);
}

/**
 * #1131 (ERMO decided 2026-12-19): the bill was shown on the tablet and no paper came out, so
 * the table is still "Cuenta pedida". The same `precheck_printed` event with `on_screen: true`,
 * so a reader that counts bills handed over still sees it and one that counts paper can tell.
 */
export function recordBillShown(order: Order, actor: Actor, checkId?: string): Order {
  // A pull may have closed the order meanwhile: nothing to record then.
  if (order.status !== 'open') return order;
  const at = instantOf(actor.now);
  return saved(order, at, {}, [
    eventOf('precheck_printed', actor, at, {
      ticket: 'precheck',
      on_screen: true,
      // TM-2303: what the bill came to, so a later change to the total is seen.
      total: order.totals.total,
      ...(checkId === undefined ? {} : { check_id: checkId }),
    }),
  ]);
}

/**
 * #1130: the lines of a station that are marked sent although their kitchen ticket did not come
 * out (`print_failed`, not `timeout`) and that no later `print_rerouted` or copy covered. Such a
 * line may still be sent to another printer.
 */
// TODO: #2136 a dish an earlier send of the station drew and printed is not owed (two tablets' sends).
export function unprintedKitchenLines(order: Order, stationId: string): Set<string> {
  const open = new Set<string>();
  const events = [...(order.events ?? [])].sort((a, b) => a.at.localeCompare(b.at));
  for (const event of events) {
    if (event.data?.station_id !== stationId) continue;
    // A dish part-voided since (#1302) is the line that holds the rest, whichever of the two
    // an event names: a retry made after the void names the rest, the failure names the voided.
    const ids = liveLineIds(
      order,
      Array.isArray(event.data.line_ids) ? event.data.line_ids.map(String) : [],
    );
    if (
      event.kind === 'print_failed' &&
      event.data.ticket === 'kitchen' &&
      event.data.sent_anyway === true
    ) {
      for (const id of ids) open.add(id);
    } else if (
      event.kind === 'print_rerouted' ||
      (event.kind === 'reprinted' && event.data.void !== true)
    ) {
      for (const id of ids) open.delete(id);
    }
  }
  return open;
}

/** The order must be closed (a receipt is for a sale that happened). */
export function requireClosed(order: Order): void {
  if (order.status !== 'closed') {
    throw new PosError('order_not_closed', `order ${order.folio} is ${order.status}`);
  }
}

/**
 * A dish changed after a payment must leave the check owing no less than nothing: a payment is
 * never rewritten, so the server would flag a check paid more than it owes.
 */
export function covered(before: Order, order: Order): Order {
  const owed = new Map(before.checks.map((check) => [check.id, check.totals.due]));
  // Only a change that lowers what a check owes, below nothing: an order a sync already left
  // over-paid can still be worked on.
  if (
    order.checks.some(
      (check) => check.totals.due < 0 && check.totals.due < (owed.get(check.id) ?? 0),
    )
  ) {
    throw new PosError('paid_over_total', 'the order was already paid more than this would cost');
  }
  return order;
}

/** The ids of a dish and every version that replaced it or was replaced by it. */
function familyOf(order: Order, lineId: string): Set<string> {
  const family = new Set([lineId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const each of order.lines ?? []) {
      const linked =
        family.has(each.id) || (each.replaces_line_id != null && family.has(each.replaces_line_id));
      if (linked && !family.has(each.id)) {
        family.add(each.id);
        grew = true;
      }
      if (
        family.has(each.id) &&
        each.replaces_line_id != null &&
        !family.has(each.replaces_line_id)
      ) {
        family.add(each.replaces_line_id);
        grew = true;
      }
    }
  }
  return family;
}

/** What a void of a sent line records: why, waste or not, and the manager who allowed it. */
export interface VoidInput {
  reasonCode: string;
  note?: string | null;
  /** True: the kitchen already made it, so inventory counts it as waste. */
  wasPrepared: boolean;
  /**
   * Null with a null proof (#1216): the person voiding holds `pos.void` themselves (contract
   * 5.1: `by` or `authorized_by` must hold it), so no one else's PIN is asked. The store checks.
   */
  authorizedBy: string | null;
  /** Contract 5.7: the manager's proof for this line and this instant (`void.at`). */
  authorizationProof: string | null;
  /**
   * #1302: how many units of a line of several to void (1 up to its quantity); none: all of
   * them. A line is never rewritten, so fewer than all voids the whole line and adds a line of
   * the rest, sent the same instant in the same round (contract 5.1 rule 2).
   */
  qty?: number;
  /** #2049: a quick void (no PIN, the sender's, seconds after Enviar): the void says so. */
  quick?: boolean;
}

/**
 * The whole units a line holds, or null for a weight (kilos are voided whole). The server writes
 * 2.000 kilos back as "2", so a line that says it is sold by weight (`sold_by_weight`, #760), or
 * an old one whose dish is in `weightItems`, has no units (#1314).
 */
export function wholeUnits(line: OrderLine, weightItems?: ReadonlySet<string>): number | null {
  if (line.sold_by_weight ?? weightItems?.has(line.menu_item_id) === true) return null;
  return qtyUnits(line);
}

/** The line's quantity read as a whole number alone, or null with decimals. */
function qtyUnits(line: OrderLine): number | null {
  return /^\d+$/.test(line.qty) ? Number(line.qty) : null;
}

/**
 * Whether `each` is shaped as what the void of `voided` left in its place. The contract (5.3
 * rule 2) has that line without `replaces_line_id`, so it is found by what it shares with the
 * voided line: made the instant of the void, by the same person, the same dish sent in the same
 * instant and round. Instants are compared to the microsecond, as the server compares them.
 */
function leftBy(voided: OrderLine, each: OrderLine): boolean {
  return (
    voided.void != null &&
    each.id !== voided.id &&
    each.sent_at != null &&
    voided.sent_at != null &&
    instantUs(each.sent_at) === instantUs(voided.sent_at) &&
    each.round_id === voided.round_id &&
    each.menu_item_id === voided.menu_item_id &&
    each.created_by === voided.void.by &&
    instantUs(each.created_at) === instantUs(voided.void.at)
  );
}

/**
 * The line a partial void left in place of `voided`. #1831 review: one to one and never back:
 * the only line so shaped, made after `voided` (so two lines are never each other's), that no
 * other voided line can claim; else the void took the whole line (`voided_qty.remainder_of`).
 */
export function remainderOf(order: Order, voided: OrderLine): OrderLine | undefined {
  const lines = order.lines ?? [];
  const left = lines.filter((each) => leftBy(voided, each));
  const [rest] = left;
  if (left.length !== 1 || rest === undefined) return undefined;
  if (!(instantUs(rest.created_at) > instantUs(voided.created_at))) return undefined;
  if (lines.some((each) => each.id !== voided.id && leftBy(each, rest))) return undefined;
  return rest;
}

/**
 * #1831 (proposed, recommended default "cambiar-extras"): the line a "Cambiar extras" put in place
 * of `voided`: the leftover of a partial void that keeps every unit (the same whole quantity), so
 * only its options and price may differ; a weight is never one (`tamal_pos_core.voided_qty`).
 * One to one and never back: the new line is the only one the void left, no other voided line
 * claims it, and it was made after the line it replaces. Anything else is an ordinary void.
 */
export function changeOf(order: Order, voided: OrderLine): OrderLine | undefined {
  const rest = remainderOf(order, voided);
  const whole = qtyUnits(voided);
  if (rest === undefined || whole === null || qtyUnits(rest) !== whole) return undefined;
  return rest;
}

/**
 * #1831: what a change of extras took off the bill: the old line's gross less the new one's, 0
 * when the price stayed or went up; null when `voided` is no change of extras.
 */
export function changeDrop(order: Order, voided: OrderLine): Centavos | null {
  const now = changeOf(order, voided);
  if (now === undefined) return null;
  const drop = lineGross(voided) - lineGross(now);
  return (drop > 0 ? drop : 0) as Centavos;
}

/**
 * A void the corte counts: of a line a station received, but a change of extras that kept or
 * raised the price (#1831), which is no void at all.
 */
export function countsAsVoid(order: Order, line: OrderLine): boolean {
  return line.void != null && line.sent_at != null && changeDrop(order, line) !== 0;
}

/**
 * The dishes that stand where these line ids were sent: a line a partial void took part of is
 * replaced by the line that holds the rest (#1302), so a ticket that never came out, or a copy of
 * one, lists the rest and not the voided line (the kitchen never saw the new id).
 */
export function liveLineIds(order: Order, ids: Iterable<string>): Set<string> {
  const byId = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
  const out = new Set<string>();
  for (const id of ids) {
    let current = byId.get(id);
    const seen = new Set<string>();
    while (current?.void != null && !seen.has(current.id)) {
      seen.add(current.id);
      const rest = remainderOf(order, current);
      if (rest === undefined) break;
      current = rest;
    }
    out.add(current?.id ?? id);
  }
  return out;
}

/**
 * How many units a void took: the whole line, or what a partial void left out of it (#1302).
 * A weight has no units: its quantity as it is.
 */
export function voidedQty(order: Order, voided: OrderLine): string {
  const rest = remainderOf(order, voided); // TODO: #1599 index a bill's leftovers once
  // The quantity alone, as the server's rule reads it (`voided_qty.py`): a partial void made
  // before a line was known as kilos still counts the units it took (#1314).
  const whole = qtyUnits(voided);
  const kept = rest === undefined ? null : qtyUnits(rest);
  // A rest bigger than the line (a malformed document) is no partial void: the line as it is.
  return whole === null || kept === null || kept > whole ? voided.qty : String(whole - kept);
}

/**
 * #1309: what the units a void took are worth: the line's gross, or for a partial void the taken
 * units at the line's price, rounded once (`tamal_pos_core.voided_qty.voided_gross`).
 */
export function voidedGross(order: Order, voided: OrderLine): Centavos {
  // #1831: a change of extras takes off only what the price went down by.
  const drop = changeDrop(order, voided);
  if (drop !== null) return drop;
  const taken = voidedQty(order, voided);
  if (taken === voided.qty) return voided.amounts.gross;
  return lineGross({ ...voided, qty: taken as OrderLine['qty'] });
}

/**
 * Voids a line the kitchen received. It stays on the order, crossed out, and stops counting.
 * A sent line needs a manager's proof; a line nobody sent is taken off with `removeLine`.
 */
export function voidLine(order: Order, lineId: string, input: VoidInput, actor: Actor): Order {
  requireOpen(order);
  const line = findLine(order, lineId);
  if (line.void != null) {
    throw new PosError('line_voided', `"${line.name}" is no longer on the order`);
  }
  if (line.sent_at == null) {
    throw new PosError('line_not_sent', `"${line.name}" was not sent: take it off the order`);
  }
  const units = wholeUnits(line);
  const part = input.qty ?? units;
  if (part !== null && (units === null || !Number.isInteger(part) || part < 1 || part > units)) {
    throw new PosError('invalid', `a void takes 1 to ${String(units)} of "${line.name}"`);
  }
  const keep = part === null || units === null ? 0 : units - part;
  // A manager's discount or price approval is proved for this line's id: a new line cannot carry it.
  if (keep > 0 && (line.discount != null || line.price_approval != null)) {
    throw new PosError('line_discounted', `"${line.name}" has a discount or price: void all of it`);
  }
  if (
    input.authorizedBy === '' ||
    input.authorizationProof === '' ||
    (input.authorizedBy === null) !== (input.authorizationProof === null)
  ) {
    throw new PosError(
      'authorization_needed',
      'authorization needed: a manager must allow this void with their PIN',
    );
  }
  if (input.reasonCode === '') throw new PosError('reason_needed', 'a void needs a reason');
  const at = instantOf(actor.now);
  const voided: OrderLine = {
    ...line,
    void: {
      at,
      by: actor.by,
      authorized_by: input.authorizedBy,
      ...(input.authorizationProof === null
        ? {}
        : { authorization_proof: input.authorizationProof }),
      reason_code: input.reasonCode,
      note: textOrNull(input.note),
      was_prepared: input.wasPrepared,
      ...(input.quick === true ? { quick: true } : {}),
    },
  };
  // The older versions of this dish that nobody sent would count again once this one is gone
  // (a family always has a line that counts): they go off with it, with no manager's name.
  const family = familyOf(order, lineId);
  const offTheOrder = (each: OrderLine): OrderLine => ({
    ...each,
    void: {
      at,
      by: actor.by,
      authorized_by: null,
      reason_code: 'not_sent',
      note: null,
      was_prepared: false,
    },
  });
  // #1309: the corte counts the units a void took (`voidedGross`); the stock's waste of a
  // prepared void still counts the whole line (TODO: #1312, Arturo's depletion SQL).
  // #1302: a part of the line stays. The kitchen made it already, so the rest is a new line
  // (no `replaces_line_id`: contract 5.3 rule 2) sent at the same instant and in the same round
  // and on the same check: no ticket goes out for it, and "Repetir" and the round header still
  // list it.
  const rest: OrderLine[] =
    keep === 0
      ? []
      : [
          {
            ...line,
            id: uuidv7(actor.now),
            qty: String(keep) as DecimalString,
            replaces_line_id: null,
            superseded_by: null,
            created_at: at,
            created_by: actor.by,
            device_id: actor.deviceId,
            changed_at: { check: line.changed_at?.check ?? null, discount: null },
            amounts: { gross: ZERO, discount: ZERO, net: ZERO, tax: ZERO },
          },
        ];
  return covered(
    order,
    saved(order, at, {
      lines: [
        ...(order.lines ?? []).map((each) =>
          each.id === lineId
            ? voided
            : family.has(each.id) && each.void == null && each.sent_at == null
              ? offTheOrder(each)
              : each,
        ),
        ...rest,
      ],
    }),
  );
}

/**
 * #1280: whether voiding this dish would be refused because its check already holds a payment
 * (`paid_over_total`): the sheet says so before it asks for anything. It tries the void itself,
 * so the answer is always the rule `voidLine` applies.
 */
export function voidWouldOverpay(order: Order, lineId: string): boolean {
  try {
    voidLine(
      order,
      lineId,
      {
        reasonCode: 'x',
        note: null,
        wasPrepared: false,
        authorizedBy: null,
        authorizationProof: null,
      },
      { by: '', deviceId: '', now: Date.now() },
    );
    return false;
  } catch (error) {
    return error instanceof PosError && error.code === 'paid_over_total';
  }
}

/**
 * Another quantity, other options, another note or seat for a line nobody sent. TM-2117: a dish
 * with a discount keeps it when it charges the same; when its price moves the discount is given
 * again (`reapproval`), or the change is refused (`line_discounted`).
 */
export function replaceLine(
  order: Order,
  lineId: string,
  input: LineInput,
  actor: Actor,
  reapproval?: Reapproval,
): Order {
  requireOpen(order);
  const line = findLine(order, lineId);
  requireChangeable(line);
  return covered(order, put(order, input, actor, line, reapproval));
}

/** Takes a line nobody sent off the order. No reason from the list, no manager: nobody made it. */
export function removeLine(order: Order, lineId: string, actor: Actor): Order {
  requireOpen(order);
  const line = findLine(order, lineId);
  if (line.void != null) return order;
  requireChangeable(line);
  const at = instantOf(actor.now);
  // Taking off only the newest version of a changed dish would bring its older version back
  // (a family always has a line that counts), so every version of the dish goes in one step.
  const family = familyOf(order, line.id);
  const gone = (each: OrderLine): OrderLine =>
    family.has(each.id) && each.void == null && each.sent_at == null
      ? {
          ...each,
          void: {
            at,
            by: actor.by,
            authorized_by: null,
            reason_code: 'not_sent',
            note: null,
            was_prepared: false,
          },
        }
      : each;
  return covered(order, saved(order, at, { lines: (order.lines ?? []).map(gone) }));
}

// Discounts and courtesies (#169, proposed) ---------------------------------------------------

/** What a discount records: how much, why, and who allowed it when the person could not. */
export interface DiscountInput {
  kind: 'percent' | 'amount' | 'courtesy';
  /** `percent` only: percent points as text, above 0 up to 100, 4 decimals at most. */
  percent?: string;
  /** `amount` only: whole centavos, above 0. */
  amount?: number;
  /**
   * #1744 (proposed, "cortesia-por-plato"): `courtesy` on a dish only: how many of its units it
   * makes free, fewer than the line has (1 of 2 Gringas). Left out: all of them.
   */
  qty?: number;
  reasonCode: string;
  note?: string | null;
  /** The manager who allowed it and the proof of their PIN for this line (or order) and instant. */
  authorizedBy?: string | null;
  authorizationProof?: string | null;
  /**
   * TM-2111: a whole-bill percent on a manager's PIN only: the most it may take off, when it is
   * not what the percent is worth on the bill now (a join's PIN widens the old cap by the dishes
   * that come in, never by the ones it held back). Left out: the percent of the bill now.
   */
  cap?: Centavos;
  /**
   * TM-2277 ("descuento-grupo"): a whole-bill percent only: the group of dishes it comes off,
   * "food" (any kind but a drink) or "drinks". Left out or null: every dish.
   */
  scope?: DiscountScope | null;
}

/** The discount as the contract stores it, or the rule it breaks. */
function discountOf(input: DiscountInput, actor: Actor, at: string): Discount {
  // #920: a reason is a contract `Code` (the menu's pick-list gives one; nothing else may pass).
  if (!/^[a-z0-9_]{1,60}$/.test(input.reasonCode)) {
    throw new PosError('reason_needed', 'a discount needs a reason: 1 to 60 of a-z, 0-9 and _');
  }
  // TM-2277: a group of dishes is only for a percent (and only on the whole bill: `discountLine`).
  if (input.scope != null && input.kind !== 'percent') {
    throw new PosError('discount_invalid', 'only a percent on the whole bill is for one group');
  }
  const base = {
    reason_code: input.reasonCode,
    note: textOrNull(input.note),
    at,
    by: actor.by,
    authorized_by: input.authorizedBy ?? null,
    authorization_proof: input.authorizationProof ?? null,
  };
  if (input.kind === 'courtesy') {
    return { kind: 'courtesy', ...(input.qty === undefined ? {} : { qty: input.qty }), ...base };
  }
  if (input.qty !== undefined) {
    throw new PosError('discount_invalid', 'only a courtesy is for some of the units');
  }
  if (input.kind === 'percent') {
    const percent = input.percent ?? '';
    const value = /^\d{1,3}(\.\d{1,4})?$/.test(percent) ? Number(percent) : 0;
    if (!(value > 0 && value <= 100)) {
      throw new PosError('discount_invalid', 'a percent is above 0 and at most 100');
    }
    const scope = input.scope == null ? {} : { scope: input.scope };
    return { kind: 'percent', percent: percent as DecimalString, ...scope, ...base };
  }
  const amount = input.amount ?? 0;
  if (!Number.isSafeInteger(amount) || amount < 1) {
    throw new PosError('discount_invalid', 'an amount is whole centavos above 0');
  }
  return { kind: 'amount', amount: amount as Centavos, ...base };
}

/**
 * #1744: a courtesy on some of a dish's units is a whole number of them, fewer than it has (all
 * of them is a courtesy with no `qty`); a dish sold by weight has no units.
 */
function requireFewerUnits(line: OrderLine, qty: number | undefined): void {
  if (qty === undefined) return;
  const units = Number(line.qty);
  // a weighed line is never "some of its units", even at a whole number of kilos (#1744)
  const weighed = line.sold_by_weight === true;
  if (
    weighed ||
    !Number.isSafeInteger(qty) ||
    qty < 1 ||
    !Number.isInteger(units) ||
    qty >= units
  ) {
    throw new PosError('courtesy_qty_invalid', 'a courtesy is on 1 to fewer than all the units');
  }
}

/** Whether a manager's name and proof came together: one without the other proves nothing. */
function requireWhole(input: DiscountInput): void {
  if ((input.authorizedBy ?? '') !== '' && (input.authorizationProof ?? '') === '') {
    throw new PosError('authorization_needed', 'the manager allowed it without a proof');
  }
}

/**
 * A discount or a courtesy on one dish that counts. A new one replaces the last. A courtesy
 * is only for a line. Not for a closed order: reopen it first.
 */
export function discountLine(
  order: Order,
  lineId: string,
  input: DiscountInput,
  actor: Actor,
): Order {
  requireOpen(order);
  const line = findLine(order, lineId);
  if (line.void != null || line.superseded_by != null) {
    throw new PosError('line_voided', `"${line.name}" is no longer on the order`);
  }
  requireWhole(input);
  requireFewerUnits(line, input.qty);
  if (input.scope != null) {
    throw new PosError('discount_invalid', 'a group of dishes is for a percent on the whole bill');
  }
  // Newer than the clock of what it replaces or removed, whatever this tablet's clock says: the
  // later change wins the merge (contract 5.3), and the proof signs this very instant.
  const at = later(line.changed_at?.discount, instantOf(actor.now));
  const discount = discountOf(input, actor, at);
  return covered(
    order,
    saved(order, at, {
      lines: (order.lines ?? []).map((each) =>
        each.id === lineId
          ? { ...each, discount, changed_at: { ...each.changed_at, discount: at } }
          : each,
      ),
    }),
  );
}

/**
 * A percent or an amount off the whole order, shared across its dishes by the totals engine.
 *
 * TM-2111 (proposed, recommended default "tope-descuento", waiter loop r118): a percent a manager's
 * PIN allows carries `cap`, what it takes off the dishes that count now, in centavos: the pesos the
 * PIN sheet showed. Dishes rung later never take it past that; "Pedir PIN para ampliar" gives it
 * again, with a new cap. A person who holds `pos.discount` gives it on their own name, uncapped.
 */
export function discountOrder(order: Order, input: DiscountInput, actor: Actor): Order {
  requireOpen(order);
  if (input.kind === 'courtesy') {
    throw new PosError('discount_invalid', 'a courtesy is for one dish: use 100 %');
  }
  requireWhole(input);
  const at = later(order.changed_at?.discount, instantOf(actor.now));
  const given = discountOf(input, actor, at);
  // TM-2277: worth what it comes off, the new discount's own group (never the old one's)
  const worth = discountAmount(orderDiscountBase(order, given.scope ?? null), given);
  const discount: Discount =
    given.kind === 'percent' && (input.authorizedBy ?? '') !== ''
      ? { ...given, cap: input.cap === undefined || input.cap > worth ? worth : input.cap }
      : given;
  return covered(
    order,
    saved(order, at, { discount, changed_at: { ...order.changed_at, discount: at } }),
  );
}

/** The newest clock, so a removal is later than the discount it removes even on a slow clock. */
function later(previous: string | null | undefined, at: string): string {
  const before = previous == null ? -Infinity : Date.parse(previous);
  return Date.parse(at) > before ? at : instantOf(before + 1);
}

/** Takes the discount off a dish. Nobody's permission: it only raises what the table owes. */
// TODO: #1369 in a split by seat this can reopen a paid check (no `refusePaidMoved` here yet).
export function removeLineDiscount(order: Order, lineId: string, actor: Actor): Order {
  requireOpen(order);
  const line = findLine(order, lineId);
  if (line.discount == null) return order;
  const at = later(line.changed_at?.discount, instantOf(actor.now));
  return saved(
    order,
    at,
    {
      lines: (order.lines ?? []).map((each) =>
        each.id === lineId
          ? { ...each, discount: null, changed_at: { ...each.changed_at, discount: at } }
          : each,
      ),
    },
    [removedEvent(line.discount, lineId, actor, at)],
  );
}

/**
 * The trail of a removal (#847): who took what off and when, in the removal's own clock. The
 * server flags a removal that has none (#920).
 */
function removedEvent(
  removed: Discount,
  lineId: string | null,
  actor: Actor,
  at: string,
): OrderEvent {
  // `data` holds no null: what a discount does not have is left out (`line_id`: the order's).
  return eventOf('discount_removed', actor, at, {
    ...(lineId === null ? {} : { line_id: lineId }),
    kind: removed.kind,
    ...(removed.percent == null ? {} : { percent: removed.percent }),
    ...(removed.amount == null ? {} : { amount: removed.amount }),
    ...(removed.qty == null ? {} : { qty: removed.qty }), // #1744: a courtesy on some units
    reason_code: removed.reason_code,
  });
}

/** Takes the discount off the whole order. */
// TODO: #1369 in a split by seat this can reopen a paid check (no `refusePaidMoved` here yet).
export function removeOrderDiscount(order: Order, actor: Actor): Order {
  requireOpen(order);
  if (order.discount == null) return order;
  const at = later(order.changed_at?.discount, instantOf(actor.now));
  return saved(order, at, { discount: null, changed_at: { ...order.changed_at, discount: at } }, [
    removedEvent(order.discount, null, actor, at),
  ]);
}
