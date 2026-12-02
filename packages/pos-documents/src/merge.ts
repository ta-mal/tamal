/**
 * How two versions of a document become one, on the device.
 *
 * This is `tamal_pos_core.merge` (packages/pos-core, Python) ported function by function: the
 * rules of docs/tamal/03-api-contract.md section 5.1. The server merges what devices push; the
 * device needs the same rules for one case: a pull brings the server's version of a document
 * that also has changes here that were not pushed yet. Then the device keeps
 * `mergeOrder(server, local)`: everything either side knows, each fact by its own rule. It is
 * what the server will hold once the local changes arrive, so the screen is already right.
 *
 * Keep the two side by side when either changes. Three things hold them together:
 * - `differential.test.ts` merges random pairs of orders here and in Python and compares them.
 * - The tables `ORDER_FIELDS`, `LINE_FIELDS`... below name the rule of every field of the
 *   contract's models. A field added to the contract does not compile until it has a rule.
 * - The server stays the authority: whatever the device merged is merged again by the server
 *   when it is pushed, and the device takes the server's document once nothing is pending.
 *
 * The first argument is the server's version (`old` in Python: what the server saw first), and
 * it decides the only cases where arrival matters (two versions of a fact that never changes).
 */
import type {
  CashMovement,
  Check,
  Discount,
  FiscalStatus,
  LineChangedAt,
  LineVoid,
  Order,
  OrderChangedAt,
  OrderEvent,
  OrderLine,
  OrderStatus,
  Payment,
  PaymentReversal,
  Shift,
  ShiftClose,
} from '@tamal/api-client';
import { computeOrder, MONEY_LIMITS } from '@tamal/money';
import { PosError } from './errors';
import { compareInstants, epochMicros, wireInstant } from './instant';
import { compareCodePoints, type JsonText, pythonJson, wireDecimal } from './text';

// Which rule each field follows ---------------------------------------------------------------

type Rule =
  /** Fixed when the thing is created: the server's version stands. */
  | 'fixed'
  /** Has its own clock in `changed_at`: the later change wins. */
  | 'clock'
  /** Set once: the earliest stands, and nothing clears it. */
  | 'once'
  /** Only moves forward (status, fiscal status). */
  | 'forward'
  /** A list merged by id: nothing is ever removed. */
  | 'union'
  /** Part of the split, which changes whole with its own clock. */
  | 'split'
  /** Worked out again after every merge. */
  | 'computed'
  /** Set by the server only. */
  | 'server'
  /** The later of the two. */
  | 'latest';

export const ORDER_FIELDS = {
  id: 'fixed',
  location_id: 'fixed',
  business_date: 'fixed',
  folio: 'fixed',
  opened_at: 'fixed',
  opened_by: 'fixed',
  device_id: 'fixed',
  channel: 'clock',
  table_id: 'clock',
  table_label: 'clock',
  guests: 'clock',
  assigned_to: 'clock',
  note: 'clock',
  discount: 'clock',
  changed_at: 'clock',
  split_mode: 'split',
  checks: 'split',
  status: 'forward',
  reopen_count: 'forward',
  closed_at: 'forward',
  cancelled_at: 'forward',
  merged_into_order_id: 'once',
  lines: 'union',
  payments: 'union',
  events: 'union',
  totals: 'computed',
  flags: 'server',
  updated_at: 'latest',
} as const satisfies Record<keyof Order, Rule>;

export const LINE_FIELDS = {
  id: 'fixed',
  menu_item_id: 'fixed',
  name: 'fixed',
  short_name: 'fixed',
  qty: 'fixed',
  unit_price: 'fixed',
  tax_rate: 'fixed',
  modifiers: 'fixed',
  note: 'fixed',
  seat: 'fixed',
  station_id: 'fixed',
  created_at: 'fixed',
  created_by: 'fixed',
  device_id: 'fixed',
  check_id: 'clock',
  discount: 'clock',
  changed_at: 'clock',
  sent_at: 'once',
  void: 'once',
  replaces_line_id: 'fixed',
  superseded_by: 'computed',
  amounts: 'computed',
} as const satisfies Record<keyof OrderLine, Rule>;

export const PAYMENT_FIELDS = {
  id: 'fixed',
  check_id: 'fixed',
  shift_id: 'fixed',
  method: 'fixed',
  amount: 'fixed',
  tip: 'fixed',
  tendered: 'fixed',
  change: 'fixed',
  reference: 'fixed',
  created_at: 'fixed',
  created_by: 'fixed',
  device_id: 'fixed',
  reversal: 'once',
} as const satisfies Record<keyof Payment, Rule>;

export const CHECK_FIELDS = {
  id: 'fixed',
  label: 'fixed',
  seq: 'split',
  in_split: 'split',
  equal_part: 'computed',
  fiscal_status: 'forward',
  status: 'computed',
  totals: 'computed',
} as const satisfies Record<keyof Check, Rule>;

export const SHIFT_FIELDS = {
  id: 'fixed',
  location_id: 'fixed',
  device_id: 'fixed',
  business_date: 'fixed',
  opened_at: 'fixed',
  opened_by: 'fixed',
  opening_float: 'fixed',
  close: 'once',
  status: 'computed',
  updated_at: 'latest',
  flags: 'server',
} as const satisfies Record<keyof Shift, Rule>;

/** The clocks an order and a line carry. A new clock in the contract needs its fact below. */
const ORDER_CLOCKS = {
  table: true,
  guests: true,
  assigned_to: true,
  note: true,
  channel: true,
  discount: true,
  split: true,
} as const satisfies Record<keyof OrderChangedAt, true>;
const LINE_CLOCKS = { check: true, discount: true } as const satisfies Record<
  keyof LineChangedAt,
  true
>;
export const CLOCKS = { order: ORDER_CLOCKS, line: LINE_CLOCKS };

// The pieces every rule is made of ------------------------------------------------------------

type Clock = string | null | undefined;

/** The clock of a fact nobody changed: older than any change. */
const NEVER = Number.NEGATIVE_INFINITY;

function clockOf(clock: Clock): number {
  return clock == null ? NEVER : epochMicros(clock);
}

function lower(id: string): string {
  return id.toLowerCase();
}

function firstById<T extends { id: string }>(items: readonly T[]): Map<string, T> {
  const found = new Map<string, T>();
  for (const item of items) {
    const key = lower(item.id);
    if (!found.has(key)) found.set(key, item);
  }
  return found;
}

/** Everything either side has, once. `both` merges an item the two sides share. */
function union<T extends { id: string }>(
  old: readonly T[],
  next: readonly T[],
  both: (old: T, next: T) => T,
): T[] {
  const mine = firstById(old);
  const theirs = firstById(next);
  const merged: T[] = [];
  for (const [key, item] of mine) {
    const other = theirs.get(key);
    merged.push(other === undefined ? item : both(item, other));
  }
  for (const [key, item] of theirs) if (!mine.has(key)) merged.push(item);
  return merged;
}

/** The side that wrote a fact last. Equal clocks: the value that sorts last as text. */
function lastWritten<T>(
  old: T,
  next: T,
  clock: (side: T) => Clock,
  value: (side: T) => JsonText,
): T {
  if (old === next) return old;
  const oldClock = clockOf(clock(old));
  const nextClock = clockOf(clock(next));
  if (oldClock !== nextClock) return nextClock > oldClock ? next : old;
  return pythonJson(value(next)) > pythonJson(value(old)) ? next : old;
}

function earliest(old: Clock, next: Clock): string | null {
  if (old == null || next == null) return old ?? next ?? null;
  return compareInstants(next, old) < 0 ? next : old;
}

/**
 * A fact that is set once: the one that happened first stands. Same instant: the one that
 * sorts first as text, where the text is the server's (`model_dump_json`).
 */
function earliestFact<T extends { at: string }>(
  old: T | null | undefined,
  next: T | null | undefined,
  text: (fact: T) => string,
): T | null {
  if (old == null || next == null) return old ?? next ?? null;
  if (old === next) return old;
  const order = compareInstants(old.at, next.at);
  if (order !== 0) return order < 0 ? old : next;
  return compareCodePoints(text(old), text(next)) <= 0 ? old : next;
}

function byCreation<T extends { created_at: string; id: string }>(a: T, b: T): number {
  return compareInstants(a.created_at, b.created_at) || compareCodePoints(lower(a.id), lower(b.id));
}

// The server's text of the facts that can tie --------------------------------------------------

function discountText(discount: Discount | null | undefined): JsonText {
  if (discount == null) return null;
  return {
    kind: discount.kind,
    percent: discount.percent == null ? null : wireDecimal(discount.percent),
    amount: discount.amount ?? null,
    reason_code: discount.reason_code,
    note: discount.note ?? null,
    at: wireInstant(discount.at),
    by: lower(discount.by),
    authorized_by: discount.authorized_by == null ? null : lower(discount.authorized_by),
    authorization_proof: discount.authorization_proof ?? null,
  };
}

// The keys below are in the order the server's models declare them: its text keeps that order.
function voidText(fact: LineVoid): string {
  return JSON.stringify({
    at: wireInstant(fact.at),
    by: lower(fact.by),
    authorized_by: fact.authorized_by == null ? null : lower(fact.authorized_by),
    authorization_proof: fact.authorization_proof ?? null,
    reason_code: fact.reason_code,
    note: fact.note ?? null,
    was_prepared: fact.was_prepared,
  });
}

function reversalText(fact: PaymentReversal): string {
  return JSON.stringify({
    at: wireInstant(fact.at),
    by: lower(fact.by),
    authorized_by: fact.authorized_by == null ? null : lower(fact.authorized_by),
    authorization_proof: fact.authorization_proof ?? null,
    reason_code: fact.reason_code,
    note: fact.note ?? null,
  });
}

function closeText(fact: ShiftClose): string {
  return JSON.stringify({
    at: wireInstant(fact.at),
    by: lower(fact.by),
    counted: (fact.counted ?? []).map((each) => ({
      denomination: each.denomination,
      count: each.count,
    })),
    counted_cash: fact.counted_cash,
    expected_cash: fact.expected_cash,
    difference: fact.difference,
    note: fact.note ?? null,
  });
}

// Orders ---------------------------------------------------------------------------------------

// "Open, then closed or cancelled." When one device closed (it was paid) and another cancelled
// the same order, the sale wins.
const STATUS_RANK: Readonly<Record<OrderStatus, number>> = { open: 0, cancelled: 1, closed: 2 };
const FISCAL_RANK: Readonly<Record<FiscalStatus, number>> = {
  none: 0,
  requested: 1,
  in_global: 2,
  stamped: 3,
};

function mergeLine(old: OrderLine, next: OrderLine): OrderLine {
  if (old === next) return old;
  const check = lastWritten(
    old,
    next,
    (line) => line.changed_at?.check,
    (line) => ({ check_id: lower(line.check_id) }),
  );
  const discount = lastWritten(
    old,
    next,
    (line) => line.changed_at?.discount,
    (line) => ({ discount: discountText(line.discount) }),
  );
  return {
    ...old, // what is not named here is what the line is: fixed
    check_id: check.check_id,
    discount: discount.discount ?? null,
    changed_at: {
      check: check.changed_at?.check ?? null,
      discount: discount.changed_at?.discount ?? null,
    },
    sent_at: earliest(old.sent_at, next.sent_at),
    void: earliestFact(old.void, next.void, voidText),
  };
}

function mergePayment(old: Payment, next: Payment): Payment {
  if (old === next) return old;
  return { ...old, reversal: earliestFact(old.reversal, next.reversal, reversalText) };
}

function keepFirst(old: OrderEvent): OrderEvent {
  return old;
}

function inSplit(check: Check): boolean {
  return check.in_split !== false;
}

function bySeq(a: Check, b: Check): number {
  return a.seq - b.seq;
}

function splitText(order: Order): JsonText {
  const members = order.checks
    .filter(inSplit)
    .map((check): [number, string] => [check.seq, lower(check.id)])
    .sort((a, b) => a[0] - b[0] || compareCodePoints(a[1], b[1]));
  return [order.split_mode ?? 'none', members];
}

/**
 * The checks of the split that was written last, then every other check something still
 * points at. Nothing is moved to make a split fit: a line and a payment keep their check.
 */
function mergeChecks(
  old: Order,
  next: Order,
  split: Order,
  lines: readonly OrderLine[],
  payments: readonly Payment[],
): Check[] {
  const all = [...old.checks, ...next.checks];
  const known = firstById(all); // a check's label is fixed: first seen
  const fiscal = new Map<string, FiscalStatus>();
  for (const check of all) {
    const key = lower(check.id);
    const had = fiscal.get(key) ?? 'none';
    const has = check.fiscal_status ?? 'none';
    fiscal.set(key, FISCAL_RANK[has] > FISCAL_RANK[had] ? has : had);
  }

  const members = split.checks.filter(inSplit).sort(bySeq);
  const last = members.at(-1);
  if (last === undefined) throw new PosError('invalid', 'no check of the order is in its split');
  const memberIds = new Set(members.map((check) => lower(check.id)));
  const inUse = new Set<string>();
  for (const line of lines) inUse.add(lower(line.check_id));
  for (const payment of payments) inUse.add(lower(payment.check_id));
  for (const [key, status] of fiscal) if (status !== 'none') inUse.add(key);

  const numbered = members.map((check) => ({ key: lower(check.id), seq: check.seq, member: true }));
  [...inUse]
    .filter((key) => !memberIds.has(key))
    .sort(compareCodePoints)
    .forEach((key, index) => {
      numbered.push({ key, seq: last.seq + index + 1, member: false });
    });
  if (numbered.some((each) => each.seq > MONEY_LIMITS.maxCount)) {
    throw new PosError('invalid', 'a check would get a number beyond what the contract carries');
  }

  const equal = split.split_mode === 'equal';
  return numbered.map(({ key, seq, member }, index) => {
    const check = known.get(key);
    if (check === undefined) {
      throw new PosError('invalid', `a line or a payment points at check ${key}, not in the order`);
    }
    return {
      ...check,
      seq,
      in_split: member,
      fiscal_status: fiscal.get(key) ?? 'none',
      equal_part: equal ? { part: index + 1, parts: numbered.length } : null,
    };
  });
}

function mergeStatus(
  old: Order,
  next: Order,
): Pick<Order, 'status' | 'reopen_count' | 'closed_at' | 'cancelled_at'> {
  const oldCount = old.reopen_count ?? 0;
  const nextCount = next.reopen_count ?? 0;
  const step = nextCount - oldCount || STATUS_RANK[next.status] - STATUS_RANK[old.status];
  const ahead = step > 0 ? next : old;
  // The same step on both sides: its instant is the earliest one.
  const same = step === 0;
  return {
    status: ahead.status,
    reopen_count: ahead.reopen_count ?? 0,
    closed_at: same ? earliest(old.closed_at, next.closed_at) : (ahead.closed_at ?? null),
    cancelled_at: same
      ? earliest(old.cancelled_at, next.cancelled_at)
      : (ahead.cancelled_at ?? null),
  };
}

/** Set once. It carries no instant, so two different answers are settled by the id. */
function mergedInto(old: Order, next: Order): string | null {
  const targets = [old.merged_into_order_id, next.merged_into_order_id]
    .filter((id): id is string => id != null)
    .map(lower)
    .sort(compareCodePoints);
  return targets[0] ?? null;
}

// Lines that replace one another (`tamal_pos_core.replaced`) -------------------------------

/**
 * The original line of a family: follow `replaces_line_id` back as far as it goes. A line
 * that names one the order does not have, or a loop a broken client made, is its own original.
 */
function rootOf(line: OrderLine, byId: ReadonlyMap<string, OrderLine>): string {
  const seen = new Set([lower(line.id)]);
  let current = line;
  while (current.replaces_line_id != null) {
    const before = byId.get(lower(current.replaces_line_id));
    if (before === undefined || seen.has(lower(before.id))) break;
    seen.add(lower(before.id));
    current = before;
  }
  return lower(current.id);
}

/**
 * The lines of a family that count: the ones a station received, or else the one created
 * last. None when every one was voided.
 */
function standing(family: readonly OrderLine[]): OrderLine[] {
  const candidates = family.filter((line) => line.void == null);
  const sent = candidates.filter((line) => line.sent_at != null);
  if (sent.length > 0 || candidates.length === 0) return sent;
  return [candidates.reduce((last, line) => (byCreation(line, last) > 0 ? line : last))];
}

/**
 * The lines with `superseded_by` set where another line of their family counts in their place,
 * and cleared everywhere else. Worked out again on every merge, like an amount. `lines` are in
 * the order of every merged document (`byCreation`).
 */
function withSuperseded(lines: readonly OrderLine[]): OrderLine[] {
  const byId = new Map(lines.map((line) => [lower(line.id), line]));
  const families = new Map<string, OrderLine[]>();
  for (const line of lines) {
    const root = rootOf(line, byId);
    const family = families.get(root);
    if (family) family.push(line);
    else families.set(root, [line]);
  }
  const answer = new Map<string, string | null>();
  for (const family of families.values()) {
    const stand = standing(family);
    const keeps = new Set(stand.map((line) => lower(line.id)));
    // When several were sent, the last of them is the one the others point at.
    const last = stand.reduce<OrderLine | null>(
      (latest, line) => (latest === null || byCreation(line, latest) > 0 ? line : latest),
      null,
    );
    for (const line of family) {
      const superseded = line.void == null && !keeps.has(lower(line.id));
      answer.set(lower(line.id), superseded && last !== null ? last.id : null);
    }
  }
  return lines.map((line) => ({ ...line, superseded_by: answer.get(lower(line.id)) ?? null }));
}

function join(old: Order, next: Order): Order {
  // Of the lines that replaced one another, one counts.
  const lines = withSuperseded(
    union(old.lines ?? [], next.lines ?? [], mergeLine).sort(byCreation),
  );
  const payments = union(old.payments ?? [], next.payments ?? [], mergePayment).sort(byCreation);
  const events = union(old.events ?? [], next.events ?? [], keepFirst).sort(
    (a, b) => compareInstants(a.at, b.at) || compareCodePoints(lower(a.id), lower(b.id)),
  );

  const table = lastWritten(
    old,
    next,
    (order) => order.changed_at?.table,
    (order) => ({
      table_id: order.table_id == null ? null : lower(order.table_id),
      table_label: order.table_label ?? null,
    }),
  );
  const guests = lastWritten(
    old,
    next,
    (order) => order.changed_at?.guests,
    (order) => ({ guests: order.guests ?? null }),
  );
  const assignedTo = lastWritten(
    old,
    next,
    (order) => order.changed_at?.assigned_to,
    (order) => ({ assigned_to: lower(order.assigned_to) }),
  );
  const note = lastWritten(
    old,
    next,
    (order) => order.changed_at?.note,
    (order) => ({ note: order.note ?? null }),
  );
  const channel = lastWritten(
    old,
    next,
    (order) => order.changed_at?.channel,
    (order) => ({ channel: order.channel }),
  );
  const discount = lastWritten(
    old,
    next,
    (order) => order.changed_at?.discount,
    (order) => ({ discount: discountText(order.discount) }),
  );
  const split = lastWritten(old, next, (order) => order.changed_at?.split, splitText);

  return computeOrder({
    ...old, // what is not named here is fixed at creation
    table_id: table.table_id ?? null,
    table_label: table.table_label ?? null,
    guests: guests.guests ?? null,
    assigned_to: assignedTo.assigned_to,
    note: note.note ?? null,
    channel: channel.channel,
    discount: discount.discount ?? null,
    ...mergeStatus(old, next),
    split_mode: split.split_mode ?? 'none',
    changed_at: {
      table: table.changed_at?.table ?? null,
      guests: guests.changed_at?.guests ?? null,
      assigned_to: assignedTo.changed_at?.assigned_to ?? null,
      note: note.changed_at?.note ?? null,
      channel: channel.changed_at?.channel ?? null,
      discount: discount.changed_at?.discount ?? null,
      split: split.changed_at?.split ?? null,
    },
    merged_into_order_id: mergedInto(old, next),
    lines,
    checks: mergeChecks(old, next, split, lines, payments),
    payments,
    events,
    updated_at:
      compareInstants(next.updated_at, old.updated_at) > 0 ? next.updated_at : old.updated_at,
  });
}

/**
 * The server's version and the device's, as one order: what the server will hold once the
 * device's changes arrive. Flags are the server's: the device never sets one.
 *
 * Throws a `MoneyError` or a `PosError` when the result cannot be computed (the server would
 * reject it too). The caller then keeps both versions and merges nothing.
 */
export function mergeOrder(server: Order, local: Order): Order {
  if (lower(server.id) !== lower(local.id)) {
    throw new PosError('invalid', `cannot merge ${local.id} into ${server.id}: different orders`);
  }
  return join(server, local);
}

/**
 * The order in the form every merged document has (contract section 5.3, rule 6): one entry
 * per id, lines and payments by `created_at` then `id`, events by `at` then `id`, the checks
 * the split left out and nothing points at dropped, the others numbered after the split's,
 * `equal_part` set, every amount and every check status computed. It is the server's
 * `_join(order, order)`: a device that pushes this form never gets `totals_mismatch`.
 */
export function canonicalOrder(order: Order): Order {
  return join(order, order);
}

// Shifts and cash ------------------------------------------------------------------------------

/** The opening is fixed at creation; of two closes, the earliest stands. */
export function mergeShift(server: Shift, local: Shift): Shift {
  if (lower(server.id) !== lower(local.id)) {
    throw new PosError('invalid', `cannot merge ${local.id} into ${server.id}: different shifts`);
  }
  const close = earliestFact(server.close, local.close, closeText);
  return {
    ...server,
    close,
    status: close === null ? 'open' : 'closed',
    updated_at:
      compareInstants(local.updated_at, server.updated_at) > 0
        ? local.updated_at
        : server.updated_at,
  };
}

/** Append-only: the version the server has is the one, with the flags it got on arrival. */
export function mergeCashMovement(server: CashMovement, local: CashMovement): CashMovement {
  if (lower(server.id) !== lower(local.id)) {
    throw new PosError('invalid', `cannot merge ${local.id} into ${server.id}: different ids`);
  }
  return server;
}
