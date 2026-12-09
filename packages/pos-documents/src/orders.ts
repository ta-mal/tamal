/**
 * Every change a device makes to an order, as a pure function: the order as it is, what the
 * person did, who and when; the order as it becomes. Nothing here touches a database: the
 * app's local store calls these and saves the result.
 *
 * These functions are where the client's rules of the contract live (section 5.3), so a
 * screen cannot get them wrong:
 * - ids are made here (UUIDv7) and never reused;
 * - a line, a payment and an event are added and never rewritten;
 * - a fact that changes moves its own clock in `changed_at`, never earlier than it was;
 * - a set-once fact (`sent_at`, a void, a reversal) is written once and never cleared;
 * - a change of the split is one action that numbers the new check and moves the lines;
 * - text is `null` or has something in it;
 * - every result is in the merged form with every amount computed (`canonicalOrder`).
 *
 * A function that has nothing to change returns the order it was given, the same object, so
 * the caller can tell and save nothing.
 */
import {
  type Centavos,
  type Check,
  type DecimalString,
  type Discount,
  type DiscountKind,
  type Location,
  type MenuItem,
  type ModifierGroup,
  type Order,
  type OrderChangedAt,
  type OrderChannel,
  type OrderEvent,
  type OrderEventKind,
  type OrderLine,
  type Payment,
  type PaymentMethod,
  type Totals,
} from '@tamal/api-client';
import { changeDue, MONEY_LIMITS } from '@tamal/money';
import { businessDate } from './businessDate';
import { PosError } from './errors';
import { instantOf, laterOf, nextClock } from './instant';
import { canonicalOrder } from './merge';
import { wireDecimal } from './text';
import { uuidv7 } from './uuid';

/** Who is doing it, on which device and when. Every fact of a document records all three. */
export interface Actor {
  /** The staff member at the screen. */
  by: string;
  deviceId: string;
  /** The device's clock. */
  now: Date | number;
}

interface Stamp {
  at: string;
  ms: number;
  by: string;
  deviceId: string;
}

function stampOf(actor: Actor): Stamp {
  const ms = typeof actor.now === 'number' ? actor.now : actor.now.getTime();
  return { at: instantOf(ms), ms, by: actor.by, deviceId: actor.deviceId };
}

/** Who allowed it, when the person at the screen may not do it alone (a manager's PIN). */
export interface Authorization {
  authorizedBy?: string | null;
}

export interface Reason extends Authorization {
  reasonCode: string;
  note?: string | null;
}

// Small checks of what a caller hands over -----------------------------------------------------

const ZERO = 0 as Centavos;
const CODE = /^[a-z0-9_]{1,60}$/;

function noTotals(): Totals {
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

/** Text of a document: trimmed, and `null` when nothing is left (contract rule 8). */
function textOrNull(value: string | null | undefined, max: number, what: string): string | null {
  const text = value?.trim() ?? '';
  if (text === '') return null;
  if (text.length > max) throw new PosError('invalid', `${what} is longer than ${max} characters`);
  return text;
}

function reasonCode(value: string): string {
  if (!CODE.test(value)) throw new PosError('invalid', `not a reason code: ${value}`);
  return value;
}

/** A count of the contract (a seat, the guests): a whole number from 1 to 9,999. */
function wholeNumber(value: number | null | undefined, what: string): number | null {
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || value < 1 || value > MONEY_LIMITS.maxCount) {
    throw new PosError('invalid', `${what} must be a whole number from 1 to 9,999`);
  }
  return value;
}

function requireOpen(order: Order): void {
  if (order.status !== 'open') {
    throw new PosError('order_not_open', `order ${order.folio} is ${order.status}`);
  }
}

function lineOf(order: Order, lineId: string): OrderLine {
  const line = order.lines?.find((each) => each.id === lineId);
  if (line === undefined) throw new PosError('not_found', `line ${lineId} is not in the order`);
  return line;
}

function checkOf(order: Order, checkId: string): Check {
  const check = order.checks.find((each) => each.id === checkId);
  if (check === undefined) throw new PosError('not_found', `check ${checkId} is not in the order`);
  return check;
}

function inSplit(check: Check): boolean {
  return check.in_split !== false;
}

/** The checks of the split, in the order they are printed. */
function members(order: Order): Check[] {
  return order.checks.filter(inSplit).sort((a, b) => a.seq - b.seq);
}

function firstMember(order: Order): Check {
  const [first] = members(order);
  if (first === undefined) throw new PosError('invalid', 'no check of the order is in its split');
  return first;
}

interface EventExtra extends Authorization {
  reasonCode?: string | null;
  note?: string | null;
  /** What the event was about. An entry with nothing to say is left out. */
  data?: Readonly<Record<string, string | readonly string[] | null | undefined>>;
}

function dataOf(entries: EventExtra['data'] = {}): NonNullable<OrderEvent['data']> {
  const data: NonNullable<OrderEvent['data']> = {};
  for (const [key, value] of Object.entries(entries)) if (value != null) data[key] = value;
  return data;
}

function eventOf(stamp: Stamp, kind: OrderEventKind, extra: EventExtra = {}): OrderEvent {
  return {
    id: uuidv7(stamp.ms),
    kind,
    at: stamp.at,
    by: stamp.by,
    authorized_by: extra.authorizedBy ?? null,
    device_id: stamp.deviceId,
    reason_code: extra.reasonCode == null ? null : reasonCode(extra.reasonCode),
    note: textOrNull(extra.note, 500, 'the note'),
    data: dataOf(extra.data),
  };
}

type ClockName = keyof OrderChangedAt;

/** The order's clocks with one of them moved (contract section 5.3, rule 3). */
function moved(order: Order, name: ClockName, stamp: Stamp): OrderChangedAt {
  return { ...order.changed_at, [name]: nextClock(order.changed_at?.[name], stamp.at) };
}

/** The change, in the form every merged document has, with `updated_at` moved. */
function saved(
  order: Order,
  stamp: Stamp,
  patch: Partial<Order>,
  events: OrderEvent[] = [],
): Order {
  return canonicalOrder({
    ...order,
    ...patch,
    events: [...(patch.events ?? order.events ?? []), ...events],
    updated_at: laterOf(stamp.at, order.updated_at),
  });
}

// Opening --------------------------------------------------------------------------------------

export interface OpenOrder {
  /** The location of the device: its id, its time zone and its cutoff give the business date. */
  location: Pick<Location, 'id' | 'timezone' | 'business_day_cutoff'>;
  /** The device's next human number (`B-0017`). The local store issues it. */
  folio: string;
  channel: OrderChannel;
  table?: { id: string; label: string } | null;
  guests?: number | null;
  note?: string | null;
  /** The waiter the order belongs to. Left out: the person opening it. */
  assignedTo?: string;
}

export function openOrder(input: OpenOrder, actor: Actor): Order {
  const stamp = stampOf(actor);
  const folio = textOrNull(input.folio, 20, 'the folio');
  if (folio === null) throw new PosError('invalid', 'an order needs a folio');
  const check: Check = {
    id: uuidv7(stamp.ms),
    seq: 1,
    label: null,
    equal_part: null,
    in_split: true,
    status: 'open',
    fiscal_status: 'none',
    totals: noTotals(),
  };
  return canonicalOrder({
    id: uuidv7(stamp.ms),
    location_id: input.location.id,
    business_date: businessDate(
      stamp.at,
      input.location.timezone,
      input.location.business_day_cutoff,
    ),
    folio,
    channel: input.channel,
    table_id: input.table?.id ?? null,
    table_label: input.table == null ? null : textOrNull(input.table.label, 500, 'the table'),
    guests: wholeNumber(input.guests, 'guests'),
    status: 'open',
    split_mode: 'none',
    reopen_count: 0,
    opened_at: stamp.at,
    opened_by: stamp.by,
    assigned_to: input.assignedTo ?? stamp.by,
    device_id: stamp.deviceId,
    closed_at: null,
    cancelled_at: null,
    merged_into_order_id: null,
    note: textOrNull(input.note, 500, 'the note'),
    discount: null,
    changed_at: {
      table: null,
      guests: null,
      assigned_to: null,
      note: null,
      channel: null,
      discount: null,
      split: null,
    },
    lines: [],
    checks: [check],
    payments: [],
    events: [eventOf(stamp, 'opened')],
    totals: noTotals(),
    updated_at: stamp.at,
    flags: [],
  });
}

// Lines ----------------------------------------------------------------------------------------

export interface LineInput {
  /** The dish, as the menu on the device has it now: its name, price and tax are copied. */
  item: MenuItem;
  /** The modifier groups the dish names (`item.modifier_group_ids`), from the same menu. */
  groups?: readonly ModifierGroup[];
  /** The options taken, by id. Each once unless `qty` says more. */
  options?: readonly { optionId: string; qty?: number }[];
  /** Above 0. A decimal for what is sold by weight. Left out: `"1"`. */
  qty?: DecimalString;
  note?: string | null;
  seat?: number | null;
  /** The check it goes on. Left out: the first check of the split. */
  checkId?: string;
  /**
   * Join the lines not yet sent that are this very thing (the same dish at the same price,
   * with the same options, note, seat and check, in whole quantities): they are taken back
   * and one line with the quantities added up takes their place. Five taps on a dish are then
   * one line of five for the kitchen, not five lines of one. Left out: the line is added as
   * it is, beside any other like it.
   */
  merge?: boolean;
}

function modifiersOf(input: LineInput): NonNullable<OrderLine['modifiers']> {
  const groups = (input.item.modifier_group_ids ?? [])
    .map((id) => input.groups?.find((group) => group.id === id))
    .filter((group): group is ModifierGroup => group !== undefined && group.is_active !== false);
  const wanted = new Map<string, number>();
  for (const option of input.options ?? []) {
    const times = option.qty ?? 1;
    if (!Number.isSafeInteger(times) || times < 1 || times > MONEY_LIMITS.maxCount) {
      throw new PosError('invalid', 'a modifier is taken a whole number of times, from 1 up');
    }
    wanted.set(option.optionId, (wanted.get(option.optionId) ?? 0) + times);
  }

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
      modifiers.push({
        group_id: group.id,
        option_id: option.id,
        name: option.name,
        price_delta: option.price_delta ?? ZERO,
        qty: times,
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
 * The reason written on a line that was taken off the order before any station received it.
 * These are not voids of the restaurant's list (`PosSettings.void_reasons`): nothing was made,
 * nobody has to authorize it (contract 5.2: `permission_missing` looks at sent lines only) and
 * a report of voids has no business counting it.
 */
export const UNSENT_REASON = {
  /** The person took it off. */
  removed: 'not_sent',
  /** Another line took its place: another quantity, other options, another note or seat. */
  replaced: 'replaced',
} as const;

function lineOfInput(
  order: Order,
  input: LineInput,
  stamp: Stamp,
  alreadyOrdered = false,
): OrderLine {
  const { item } = input;
  // What is already on the order may be kept, noted or reduced after the dish ran out.
  if (!alreadyOrdered && (item.is_active === false || item.is_available === false)) {
    throw new PosError('item_unavailable', `"${item.name}" cannot be sold right now`);
  }
  const check = input.checkId === undefined ? firstMember(order) : checkOf(order, input.checkId);
  return {
    id: uuidv7(stamp.ms),
    menu_item_id: item.id,
    name: item.name,
    // What the kitchen ticket prints, as the menu had it when the dish was sold.
    short_name: textOrNull(item.short_name, 24, 'the short name'),
    qty: (input.qty === undefined ? '1' : wireDecimal(input.qty)) as DecimalString,
    unit_price: item.price,
    tax_rate: item.tax_rate,
    modifiers: modifiersOf(input),
    note: textOrNull(input.note, 500, 'the note'),
    seat: wholeNumber(input.seat, 'seat'),
    check_id: check.id,
    station_id: item.station_id ?? null,
    created_at: stamp.at,
    created_by: stamp.by,
    device_id: stamp.deviceId,
    sent_at: null,
    void: null,
    discount: null,
    changed_at: { check: null, discount: null },
    amounts: { gross: ZERO, discount: ZERO, net: ZERO, tax: ZERO },
  };
}

const WHOLE = /^[0-9]+$/;

function sameModifiers(a: OrderLine, b: OrderLine): boolean {
  const [mine, theirs] = [a.modifiers ?? [], b.modifiers ?? []];
  return (
    mine.length === theirs.length &&
    mine.every((modifier, index) => {
      const other = theirs[index];
      return (
        modifier.group_id === other?.group_id &&
        modifier.option_id === other.option_id &&
        modifier.name === other.name &&
        (modifier.price_delta ?? ZERO) === (other.price_delta ?? ZERO) &&
        (modifier.qty ?? 1) === (other.qty ?? 1)
      );
    })
  );
}

/**
 * True when `line` is on the order, not sent, and the very thing `added` is: joining the two
 * changes how many, and nothing else that a kitchen, a guest or a report would see.
 */
function joins(line: OrderLine, added: OrderLine): boolean {
  return (
    line.void == null &&
    line.sent_at == null &&
    line.discount == null &&
    WHOLE.test(line.qty) &&
    line.menu_item_id === added.menu_item_id &&
    line.name === added.name &&
    // What the kitchen ticket prints (contract v0.3): a dish renamed there is another line.
    (line.short_name ?? null) === (added.short_name ?? null) &&
    line.unit_price === added.unit_price &&
    line.tax_rate === added.tax_rate &&
    line.check_id === added.check_id &&
    (line.station_id ?? null) === (added.station_id ?? null) &&
    (line.note ?? null) === (added.note ?? null) &&
    (line.seat ?? null) === (added.seat ?? null) &&
    sameModifiers(line, added)
  );
}

/** A line taken back before it was sent: voided, with one of the two reasons above. */
function takenBack(line: OrderLine, stamp: Stamp, reason: string): OrderLine {
  return {
    ...line,
    void: {
      at: stamp.at,
      by: stamp.by,
      authorized_by: null,
      reason_code: reason,
      note: null,
      was_prepared: false,
    },
  };
}

/**
 * True when the line asked for is more of the dish than the line it replaces. Whole
 * quantities are compared; anything by weight counts as more unless it is the very same.
 */
function asksForMore(input: LineInput, replaced: OrderLine): boolean {
  const wanted = input.qty === undefined ? '1' : wireDecimal(input.qty);
  if (WHOLE.test(wanted) && WHOLE.test(replaced.qty)) return BigInt(wanted) > BigInt(replaced.qty);
  return wanted !== replaced.qty;
}

/**
 * Puts a line on the order, in the place of `replaced` when there is one. With `merge`, the
 * unsent lines that are the same thing are taken back too and their quantities go to the new
 * line. Everything that happens carries one instant, the stamp's: a line was replaced by the
 * line that was created at the instant it was voided, by the same person.
 */
function putLine(order: Order, input: LineInput, stamp: Stamp, replaced: OrderLine | null): Order {
  const added = lineOfInput(
    order,
    input,
    stamp,
    replaced !== null && replaced.menu_item_id === input.item.id && !asksForMore(input, replaced),
  );
  if (replaced?.discount != null) {
    // The line that takes its place keeps the discount someone gave it, with its clock.
    added.discount = replaced.discount;
    added.changed_at = { ...added.changed_at, discount: replaced.changed_at?.discount ?? null };
  }
  const gone = new Set<OrderLine>(replaced === null ? [] : [replaced]);
  if (input.merge === true && WHOLE.test(added.qty)) {
    let qty = BigInt(added.qty);
    for (const line of order.lines ?? []) {
      if (gone.has(line) || !joins(line, added)) continue;
      gone.add(line);
      qty += BigInt(line.qty);
    }
    added.qty = qty.toString() as DecimalString;
  }
  const lines = (order.lines ?? []).map((line) =>
    gone.has(line) ? takenBack(line, stamp, UNSENT_REASON.replaced) : line,
  );
  return saved(order, stamp, { lines: [...lines, added] });
}

/** Adds one line. What a line is never changes afterwards: to correct it, replace it or void it. */
export function addLine(order: Order, input: LineInput, actor: Actor): Order {
  requireOpen(order);
  return putLine(order, input, stampOf(actor), null);
}

function requireUnsent(line: OrderLine): void {
  if (line.sent_at != null) {
    throw new PosError('line_sent', `"${line.name}" was already sent: void it, with a reason`);
  }
}

/**
 * Takes a line that was not sent off the order: nobody made it, so it needs no reason from
 * the restaurant's list and no manager. Set once, like a void: a line that is already off the
 * order stays as it is. A line a station received is refused (`line_sent`): that is `voidLine`.
 */
export function removeLine(order: Order, lineId: string, actor: Actor): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  const line = lineOf(order, lineId);
  if (line.void != null) return order;
  requireUnsent(line);
  return saved(order, stamp, {
    lines: (order.lines ?? []).map((each) =>
      each === line ? takenBack(line, stamp, UNSENT_REASON.removed) : each,
    ),
  });
}

/**
 * Puts another line in the place of one that was not sent: how a quantity, the options, the
 * note or the seat of a line change (contract 5.3, rule 2: a line is never rewritten). One
 * step: the order never has both lines, or neither. A line that is already off the order
 * (`line_voided`) or that a station received (`line_sent`) cannot be replaced.
 */
export function replaceLine(order: Order, lineId: string, input: LineInput, actor: Actor): Order {
  requireOpen(order);
  const line = lineOf(order, lineId);
  if (line.void != null) {
    throw new PosError('line_voided', `"${line.name}" is no longer on the order`);
  }
  requireUnsent(line);
  return putLine(order, input, stampOf(actor), line);
}

export interface VoidLine extends Reason {
  /** True when the kitchen already made it: inventory counts it as waste. */
  wasPrepared: boolean;
}

/** Takes a line off the order. Set once: a line that is already voided stays as it is. */
export function voidLine(order: Order, lineId: string, input: VoidLine, actor: Actor): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  const line = lineOf(order, lineId);
  if (line.void != null) return order;
  const voided: OrderLine = {
    ...line,
    void: {
      at: stamp.at,
      by: stamp.by,
      authorized_by: input.authorizedBy ?? null,
      reason_code: reasonCode(input.reasonCode),
      note: textOrNull(input.note, 500, 'the note'),
      was_prepared: input.wasPrepared,
    },
  };
  return saved(order, stamp, {
    lines: (order.lines ?? []).map((each) => (each === line ? voided : each)),
  });
}

/**
 * Marks lines as sent to their station (the kitchen, the bar). Set once: a line that was
 * already sent keeps its first instant. Left out, `lineIds` means every line not yet sent.
 * Nothing to send: the order comes back unchanged.
 */
export function sendLines(
  order: Order,
  lineIds: readonly string[] | undefined,
  actor: Actor,
): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  const wanted = lineIds === undefined ? null : new Set(lineIds.map((id) => lineOf(order, id).id));
  const sent: string[] = [];
  const lines = (order.lines ?? []).map((line) => {
    if (line.sent_at != null || line.void != null) return line;
    if (wanted !== null && !wanted.has(line.id)) return line;
    sent.push(line.id);
    return { ...line, sent_at: stamp.at };
  });
  if (sent.length === 0) return order;
  return saved(order, stamp, { lines }, [eventOf(stamp, 'sent', { data: { line_ids: sent } })]);
}

export interface DiscountInput extends Reason {
  kind: DiscountKind;
  /** Only for `percent`: above 0, at most 100. */
  percent?: DecimalString;
  /** Only for `amount`. */
  amount?: Centavos;
}

function discountOf(input: DiscountInput, stamp: Stamp): Discount {
  return {
    kind: input.kind,
    percent:
      input.kind === 'percent' && input.percent !== undefined
        ? (wireDecimal(input.percent) as DecimalString)
        : null,
    amount: input.kind === 'amount' ? (input.amount ?? null) : null,
    reason_code: reasonCode(input.reasonCode),
    note: textOrNull(input.note, 500, 'the note'),
    at: stamp.at,
    by: stamp.by,
    authorized_by: input.authorizedBy ?? null,
  };
}

/** Sets or, with `null`, removes the discount of one line. Removing moves the clock too. */
export function setLineDiscount(
  order: Order,
  lineId: string,
  discount: DiscountInput | null,
  actor: Actor,
): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  const line = lineOf(order, lineId);
  if (discount === null && line.discount == null) return order;
  const changed: OrderLine = {
    ...line,
    discount: discount === null ? null : discountOf(discount, stamp),
    changed_at: { ...line.changed_at, discount: nextClock(line.changed_at?.discount, stamp.at) },
  };
  return saved(order, stamp, {
    lines: (order.lines ?? []).map((each) => (each === line ? changed : each)),
  });
}

// The facts of the order that have their own clock ---------------------------------------------

/** Sets or, with `null`, removes the discount of the whole order. */
export function setOrderDiscount(
  order: Order,
  discount: DiscountInput | null,
  actor: Actor,
): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  if (discount === null && order.discount == null) return order;
  return saved(order, stamp, {
    discount: discount === null ? null : discountOf(discount, stamp),
    changed_at: moved(order, 'discount', stamp),
  });
}

/** Moves the order to a table, or with `null` to no table at all. */
export function moveToTable(
  order: Order,
  table: { id: string; label: string } | null,
  actor: Actor,
): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  if ((order.table_id ?? null) === (table?.id ?? null)) return order;
  const label = table === null ? null : textOrNull(table.label, 500, 'the table');
  return saved(
    order,
    stamp,
    { table_id: table?.id ?? null, table_label: label, changed_at: moved(order, 'table', stamp) },
    [
      eventOf(stamp, 'table_changed', {
        data: { from: order.table_label, to: label },
      }),
    ],
  );
}

export function setGuests(order: Order, guests: number | null, actor: Actor): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  const value = wholeNumber(guests, 'guests');
  if ((order.guests ?? null) === value) return order;
  return saved(order, stamp, { guests: value, changed_at: moved(order, 'guests', stamp) });
}

export function setOrderNote(order: Order, note: string | null, actor: Actor): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  const value = textOrNull(note, 500, 'the note');
  if ((order.note ?? null) === value) return order;
  return saved(order, stamp, { note: value, changed_at: moved(order, 'note', stamp) });
}

/** Hands the order to another waiter. */
export function assignTo(order: Order, staffId: string, actor: Actor): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  if (order.assigned_to === staffId) return order;
  return saved(
    order,
    stamp,
    { assigned_to: staffId, changed_at: moved(order, 'assigned_to', stamp) },
    [eventOf(stamp, 'waiter_changed', { data: { from: order.assigned_to, to: staffId } })],
  );
}

export function setChannel(order: Order, channel: OrderChannel, actor: Actor): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  if (order.channel === channel) return order;
  return saved(order, stamp, { channel, changed_at: moved(order, 'channel', stamp) });
}

// The split ------------------------------------------------------------------------------------

function pointedAt(order: Order, check: Check): boolean {
  return (
    (order.payments ?? []).some((payment) => payment.check_id === check.id) ||
    (check.fiscal_status ?? 'none') !== 'none'
  );
}

function newCheck(order: Order, stamp: Stamp, label?: string | null): Check {
  const highest = Math.max(...order.checks.map((check) => check.seq));
  if (highest >= MONEY_LIMITS.maxCount) {
    throw new PosError('invalid', 'the order cannot have more checks');
  }
  return {
    id: uuidv7(stamp.ms),
    seq: highest + 1,
    label: textOrNull(label, 500, 'the label'),
    equal_part: null,
    in_split: true,
    status: 'open',
    fiscal_status: 'none',
    totals: noTotals(),
  };
}

/** A line on another check: its `check_id` and the clock of that fact. */
function onCheck(line: OrderLine, checkId: string, stamp: Stamp): OrderLine {
  if (line.check_id === checkId) return line;
  return {
    ...line,
    check_id: checkId,
    changed_at: { ...line.changed_at, check: nextClock(line.changed_at?.check, stamp.at) },
  };
}

/**
 * One change of the split (contract section 5.3, rule 5): the mode, which checks are in it,
 * the lines that move, the split's clock and its event, all together.
 */
function splitChanged(
  order: Order,
  stamp: Stamp,
  mode: NonNullable<Order['split_mode']>,
  checks: Check[],
  lines: OrderLine[],
): Order {
  return saved(
    order,
    stamp,
    { split_mode: mode, checks, lines, changed_at: moved(order, 'split', stamp) },
    [eventOf(stamp, 'split_changed', { data: { split_mode: mode } })],
  );
}

export type MoveTarget =
  /** A check the split already has. */
  | { checkId: string }
  /** A new check, numbered after every other. */
  | { newCheck: { label?: string | null } };

/**
 * Split by item: puts lines on another check of the order, or on a new one. The order becomes
 * split by item as soon as it has two checks. Moving between two checks it already had only
 * changes the lines.
 */
export function moveLines(
  order: Order,
  lineIds: readonly string[],
  target: MoveTarget,
  actor: Actor,
): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  const moving = new Set(lineIds.map((id) => lineOf(order, id).id));
  if (moving.size === 0) return order;
  const created = 'newCheck' in target ? newCheck(order, stamp, target.newCheck.label) : null;
  const destination = created ?? checkOf(order, (target as { checkId: string }).checkId);
  if (!inSplit(destination)) {
    throw new PosError('invalid', 'lines can only move to a check that is in the split');
  }
  const lines = (order.lines ?? []).map((line) =>
    moving.has(line.id) ? onCheck(line, destination.id, stamp) : line,
  );
  const mode = order.split_mode ?? 'none';
  if (created === null && mode !== 'equal') {
    if (lines.every((line, index) => line === order.lines?.[index])) return order;
    return saved(order, stamp, { lines });
  }
  // A new check, or leaving an equal split: the split itself changes.
  const checks = created === null ? order.checks : [...order.checks, created];
  return splitChanged(order, stamp, 'by_item', checks, lines);
}

/**
 * Splits the total in equal parts: `parts` checks share it, the first ones taking the leftover
 * centavos. Checks the split already had are kept, in their order, and new ones are added
 * after them. A check that has a payment or an invoice cannot be left out (`check_in_use`):
 * reverse the payment first.
 */
export function splitEqually(order: Order, parts: number, actor: Actor): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  if (!Number.isSafeInteger(parts) || parts < 2 || parts > MONEY_LIMITS.maxCount) {
    throw new PosError('invalid', 'an equal split has two parts or more');
  }
  const current = members(order);
  if ((order.split_mode ?? 'none') === 'equal' && current.length === parts) return order;
  const kept = current.slice(0, parts);
  const left = current.slice(parts);
  const inUse = left.find((check) => pointedAt(order, check));
  if (inUse !== undefined) {
    throw new PosError('check_in_use', `check ${inUse.seq} has a payment or an invoice`);
  }
  let withNew: Order = order;
  const added: Check[] = [];
  while (kept.length + added.length < parts) {
    const check = newCheck(withNew, stamp);
    added.push(check);
    withNew = { ...withNew, checks: [...withNew.checks, check] };
  }
  const memberIds = new Set([...kept, ...added].map((check) => check.id));
  const home = kept[0] ?? added[0];
  if (home === undefined) throw new PosError('invalid', 'an equal split needs a check');
  // A line whose check leaves the split goes to the first check: nothing may point outside.
  const lines = (order.lines ?? []).map((line) =>
    memberIds.has(line.check_id) ? line : onCheck(line, home.id, stamp),
  );
  const checks = withNew.checks.map((check) => ({ ...check, in_split: memberIds.has(check.id) }));
  return splitChanged(order, stamp, 'equal', checks, lines);
}

/** Back to one check: every line goes to the first check of the split. */
export function unsplit(order: Order, actor: Actor): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  const current = members(order);
  if ((order.split_mode ?? 'none') === 'none' && current.length === 1) return order;
  const home = firstMember(order);
  const inUse = current.find((check) => check !== home && pointedAt(order, check));
  if (inUse !== undefined) {
    throw new PosError('check_in_use', `check ${inUse.seq} has a payment or an invoice`);
  }
  const lines = (order.lines ?? []).map((line) => onCheck(line, home.id, stamp));
  const checks = order.checks.map((check) => ({ ...check, in_split: check === home }));
  return splitChanged(order, stamp, 'none', checks, lines);
}

// Payments -------------------------------------------------------------------------------------

export interface PaymentInput {
  /** The check being paid. Left out: the first check of the split. */
  checkId?: string;
  /** The open cash shift it belongs to. The local store fills it in. */
  shiftId: string;
  method: PaymentMethod;
  /** What is applied to the check: without the tip and without the change. */
  amount: Centavos;
  tip?: Centavos;
  /** Cash handed over. The change is worked out from it. */
  tendered?: Centavos;
  /** Card last digits, transfer reference. */
  reference?: string | null;
}

/**
 * Records money received for one check. Never more than the check still owes
 * (`amount_over_due`): what is left over is change or a tip, not a payment.
 */
export function addPayment(order: Order, input: PaymentInput, actor: Actor): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  const check = input.checkId === undefined ? firstMember(order) : checkOf(order, input.checkId);
  if (input.amount > check.totals.due) {
    throw new PosError('amount_over_due', `check ${check.seq} owes less than that`);
  }
  let change: Centavos | null = null;
  if (input.tendered !== undefined) {
    if (input.tendered < input.amount) {
      throw new PosError('tendered_too_low', 'the cash handed over does not cover the amount');
    }
    change = changeDue({
      tendered: input.tendered,
      amount: input.amount,
      ...(input.tip === undefined ? {} : { tip: input.tip }),
    });
  }
  const payment: Payment = {
    id: uuidv7(stamp.ms),
    check_id: check.id,
    shift_id: input.shiftId,
    method: input.method,
    amount: input.amount,
    tip: input.tip ?? ZERO,
    tendered: input.tendered ?? null,
    change,
    reference: textOrNull(input.reference, 40, 'the reference'),
    created_at: stamp.at,
    created_by: stamp.by,
    device_id: stamp.deviceId,
    reversal: null,
  };
  return saved(order, stamp, { payments: [...(order.payments ?? []), payment] });
}

/** Takes a payment back. Set once: a payment that is already reversed stays as it is. */
export function reversePayment(
  order: Order,
  paymentId: string,
  reason: Reason,
  actor: Actor,
): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  const payment = order.payments?.find((each) => each.id === paymentId);
  if (payment === undefined) throw new PosError('not_found', `payment ${paymentId} is not here`);
  if (payment.reversal != null) return order;
  const reversed: Payment = {
    ...payment,
    reversal: {
      at: stamp.at,
      by: stamp.by,
      authorized_by: reason.authorizedBy ?? null,
      reason_code: reasonCode(reason.reasonCode),
      note: textOrNull(reason.note, 500, 'the note'),
    },
  };
  return saved(order, stamp, {
    payments: (order.payments ?? []).map((each) => (each === payment ? reversed : each)),
  });
}

// Status ---------------------------------------------------------------------------------------

/** Closes an order that owes nothing. */
export function closeOrder(order: Order, actor: Actor): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  if (order.totals.due > 0 || order.checks.some((check) => check.totals.due > 0)) {
    throw new PosError('order_has_due', `order ${order.folio} still owes`);
  }
  return saved(order, stamp, { status: 'closed', closed_at: stamp.at }, [eventOf(stamp, 'closed')]);
}

/** Cancels an order nobody paid for. With a live payment: reverse it first. */
export function cancelOrder(order: Order, reason: Reason, actor: Actor): Order {
  requireOpen(order);
  const stamp = stampOf(actor);
  if (order.totals.paid > 0) {
    throw new PosError('order_has_payments', `order ${order.folio} has a payment`);
  }
  return saved(order, stamp, { status: 'cancelled', cancelled_at: stamp.at }, [
    eventOf(stamp, 'cancelled', reason),
  ]);
}

/**
 * Cancels an order that nothing came of: no payment, and no line that is still on it or that
 * a station ever received (a dish tapped and taken off again leaves nothing). An order with
 * anything on it comes back unchanged. For a table opened by mistake: the question is asked of
 * the document as it is saved, not of what a screen last drew.
 */
export function cancelIfEmpty(order: Order, reason: Reason, actor: Actor): Order {
  if (order.status !== 'open') return order;
  const nothing =
    (order.payments ?? []).length === 0 &&
    (order.lines ?? []).every((line) => line.void != null && line.sent_at == null);
  return nothing ? cancelOrder(order, reason, actor) : order;
}

/** Opens a closed or cancelled order again: a new step, with its own closing still to come. */
export function reopenOrder(order: Order, reason: Reason, actor: Actor): Order {
  if (order.status === 'open') {
    throw new PosError('order_is_open', `order ${order.folio} is already open`);
  }
  const stamp = stampOf(actor);
  if ((order.reopen_count ?? 0) >= MONEY_LIMITS.maxCount) {
    throw new PosError('invalid', `order ${order.folio} cannot be reopened more than 9,999 times`);
  }
  return saved(
    order,
    stamp,
    {
      status: 'open',
      reopen_count: (order.reopen_count ?? 0) + 1,
      closed_at: null,
      cancelled_at: null,
    },
    [eventOf(stamp, 'reopened', reason)],
  );
}

/** A printed pre-check or receipt, added to the trail. */
export function recordPrint(
  order: Order,
  kind: Extract<OrderEventKind, 'precheck_printed' | 'receipt_printed'>,
  actor: Actor,
  checkId?: string,
): Order {
  const stamp = stampOf(actor);
  const data = checkId === undefined ? {} : { check_id: checkOf(order, checkId).id };
  return saved(order, stamp, {}, [eventOf(stamp, kind, { data })]);
}

/** Which ticket an event is about: the one a station cooks from, the bill, or the receipt. */
export type TicketKind = 'kitchen' | 'precheck' | 'receipt';

/** What happened to a ticket on its way to paper (contract section 5.6). */
export interface TicketEvent {
  ticket: TicketKind;
  /** The station of a kitchen ticket. */
  stationId?: string | null;
  /** The lines on a kitchen ticket. */
  lineIds?: readonly string[];
  /** The check of a bill or a receipt, when it was for one check of a split. */
  checkId?: string | null;
  /** The printer it was sent to: the one that failed, or the one it went to instead. */
  printer?: string | null;
  /** For `print_rerouted`: the printer it should have gone to. */
  fromPrinter?: string | null;
  /** For `print_failed`: why, in a word (`paper_out`, `offline`, `cover_open`, `timeout`...). */
  reason?: string | null;
}

/**
 * A ticket that did not come out, came out of another printer or was printed again, added
 * to the trail, so the server learns that the kitchen got something late or twice. It can be
 * added to an order in any status: a receipt is reprinted after the order is closed.
 */
export function recordTicket(
  order: Order,
  kind: Extract<OrderEventKind, 'print_failed' | 'print_rerouted' | 'reprinted'>,
  what: TicketEvent,
  actor: Actor,
): Order {
  const stamp = stampOf(actor);
  const lineIds = (what.lineIds ?? []).map((lineId) => lineOf(order, lineId).id);
  const data = {
    ticket: what.ticket,
    station_id: what.stationId,
    line_ids: lineIds.length === 0 ? null : lineIds,
    check_id: what.checkId == null ? null : checkOf(order, what.checkId).id,
    printer: textOrNull(what.printer, 120, 'the printer'),
    from_printer: textOrNull(what.fromPrinter, 120, 'the printer'),
    reason: textOrNull(what.reason, 60, 'the reason'),
  };
  return saved(order, stamp, {}, [eventOf(stamp, kind, { data })]);
}
