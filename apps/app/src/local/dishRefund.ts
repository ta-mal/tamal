import type { Centavos, Order, OrderEvent } from '@tamal/api-client';
import { type BillAfterRefunds, billAfterRefunds, counts, courtesyUnitsOf } from '@tamal/money';

/**
 * #1679 (proposed, recommended default "devolver-platillo"): the tablet's twin of
 * `tamal_pos_core.dish_refund`: a dish refunded on a closed bill is a `dish_refunded` event, the
 * bill stays closed and nothing is rewritten. Every number is read from the order's own
 * documents, so any order of arrival ends the same; both sides pass
 * `packages/api-contracts/vectors/dish_refund.json`.
 *
 * Quantities are exact (millionths in a bigint, the contract's scale), never floats.
 */

/** The reasons the app offers (`REFUND_REASONS`). */
export const REFUND_REASON_CODES = ['no_llego', 'calidad', 'cobro_de_mas', 'otro'] as const;

export const SCALE = 1_000_000n;
const PLAIN = /^([0-9]+)(?:\.([0-9]+))?$/;
// lowercase only: the server's reader and its corte query read only the canonical spelling
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_COUNT = 9999;
const MAX_ITEMS = 50;

/** A decimal string in millionths, or null when it is not a plain decimal of the contract. */
export function micro(value: unknown): bigint | null {
  const match = typeof value === 'string' ? PLAIN.exec(value) : null;
  if (match === null) return null;
  const whole = match[1] ?? '0';
  const decimals = (match[2] ?? '').replace(/0+$/, '');
  if (decimals.length > 6 || whole.replace(/^0+/, '').length > 12) return null;
  return BigInt(whole) * SCALE + BigInt(decimals.padEnd(6, '0'));
}

export const isWhole = (value: bigint): boolean => value % SCALE === 0n;
const unitsOf = (value: bigint): number => Number(value / SCALE);

/**
 * What the rule reads of a line: its quantity, its `amounts.net`, whether it counts, and how many
 * of its units a courtesy freed (`Discount.qty`, #1744; none when absent or the whole line).
 */
export interface LineFact {
  qty: string;
  net: number;
  live: boolean;
  free?: number;
}

/** What the rule reads of a payment: its amount and tip, and whether it was reversed. */
export interface PaymentFact {
  amount: number;
  tip: number;
  reversed: boolean;
}

/** One refund as the device wrote it, and the "Devolver toda la cuenta" it is part of (#1851). */
export interface Asked {
  id: string;
  atMs: number;
  paymentId: string;
  items: { lineId: string; qty: string }[];
  amount: number;
  tip: number;
  /** `data.whole_bill_id` (#1851): the parts of one whole-bill refund are one refund. */
  whole?: string | null;
}

/** What the rule gives one refund: its amount by the rule, and whether it went over. */
export interface Worked {
  id: string;
  computed: number;
  over: boolean;
}

export function unitShare(
  line: LineFact,
  qtyLine: bigint,
  done: bigint,
  qty: bigint,
): number | null {
  if (!line.live || qty <= 0n || done + qty > qtyLine) return null;
  if (isWhole(qtyLine) && isWhole(qty) && isWhole(done)) {
    // `net` shared by unit as an even split: the first `net % n` units take one centavo more.
    // The units a courtesy freed (#1744) come last and are worth nothing: `net` is what the paid
    // ones cost, so a refund takes them first.
    const paid = unitsOf(qtyLine) - (line.free ?? 0);
    const base = Math.floor(line.net / paid);
    const extra = line.net - base * paid;
    const from = Math.min(unitsOf(done), paid);
    const to = Math.min(unitsOf(done + qty), paid);
    return base * (to - from) + Math.max(0, Math.min(to, extra) - from);
  }
  return done === 0n && qty === qtyLine ? line.net : null;
}

/**
 * Each refund's amount by the rule and whether it went over, in the order of (`atMs`, id). What a
 * refund that went over asked of a dish is not taken from that dish, so a later honest one still
 * finds it; its money is taken from its payment (it was given back).
 *
 * #1851 (proposed, "devolver-toda"): the parts of one "Devolver toda la cuenta" (the same
 * `whole`) are one refund, worked out where its first part falls: every part names the same
 * dishes (else all are over), the dishes are taken once, each part's money is checked on its own
 * payment, and their `amount`s add up to the dishes' worth. If one part is over, all are; each
 * part's `computed` is the dishes' worth. `tamal_pos_core.dish_refund.work_out`'s twin.
 */
export function workOut(
  lines: ReadonlyMap<string, LineFact>,
  payments: ReadonlyMap<string, PaymentFact>,
  asked: Iterable<Asked>,
): Worked[] {
  return work(lines, payments, asked).worked;
}

/**
 * What the refunds leave: each one's view, how much of each line they took, what is left on each
 * payment (amount and tip less its refunds, 0 once reversed) and the payments whose tip went back.
 */
export interface Ledger {
  worked: Worked[];
  done: Map<string, bigint>;
  left: Map<string, number>;
  tipsBack: Set<string>;
}

const byAtThenId = (a: Asked, b: Asked): number =>
  a.atMs - b.atMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The refunds by (`atMs`, id), the parts of one whole-bill refund together where the first falls. */
function groups(asked: Iterable<Asked>): Asked[][] {
  const out: Asked[][] = [];
  const wholes = new Map<string, Asked[]>();
  for (const r of [...asked].sort(byAtThenId)) {
    const whole = r.whole ?? null;
    if (whole === null) {
      out.push([r]);
      continue;
    }
    const group = wholes.get(whole);
    if (group !== undefined) {
      group.push(r);
    } else {
      wholes.set(whole, [r]);
      out.push(wholes.get(whole) ?? []);
    }
  }
  return out;
}

function sameDishes(a: Asked['items'], b: Asked['items']): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i];
      const qty = micro(x.qty);
      return qty !== null && y?.lineId === x.lineId && qty === micro(y.qty);
    })
  );
}

/** `workOut`, and what the refunds leave (`Ledger`). */
export function work(
  lines: ReadonlyMap<string, LineFact>,
  payments: ReadonlyMap<string, PaymentFact>,
  asked: Iterable<Asked>,
): Ledger {
  const done = new Map<string, bigint>();
  const left = new Map<string, number>(
    [...payments].map(([id, p]) => [id, p.reversed ? 0 : p.amount + p.tip]),
  );
  const tipsBack = new Set<string>();
  const worked: Worked[] = [];
  for (const group of groups(asked)) {
    const lead = group[0];
    if (lead === undefined) continue;
    let over = !group.every((r) => sameDishes(r.items, lead.items));
    let computed = 0;
    const took = new Map<string, bigint>();
    for (const item of lead.items) {
      const line = lines.get(item.lineId);
      const qty = micro(item.qty);
      const qtyLine = line === undefined ? null : micro(line.qty);
      const before = (done.get(item.lineId) ?? 0n) + (took.get(item.lineId) ?? 0n);
      const share =
        line === undefined || qty === null || qtyLine === null
          ? null
          : unitShare(line, qtyLine, before, qty);
      if (share === null || qty === null) {
        over = true;
        continue;
      }
      computed += share;
      took.set(item.lineId, (took.get(item.lineId) ?? 0n) + qty);
    }
    for (const r of group) {
      const pay = payments.get(r.paymentId);
      if (pay === undefined) {
        over = true;
        continue;
      }
      if ((r.tip !== 0 && r.tip !== pay.tip) || (r.tip > 0 && tipsBack.has(r.paymentId))) {
        over = true;
      }
      const have = left.get(r.paymentId) ?? 0;
      if (r.amount + r.tip > have) over = true;
      left.set(r.paymentId, Math.max(0, have - r.amount - r.tip));
      if (r.tip > 0) tipsBack.add(r.paymentId);
    }
    if (group.reduce((sum, r) => sum + r.amount, 0) !== computed) over = true;
    if (!over) for (const [id, qty] of took) done.set(id, (done.get(id) ?? 0n) + qty);
    for (const r of group) worked.push({ id: r.id, computed, over });
  }
  return { worked, done, left, tipsBack };
}

/** The `data` of a `dish_refunded` event. */
export interface RefundData {
  payment_id: string;
  shift_id: string;
  items: { line_id: string; qty: string }[];
  amount: number;
  tip: number;
  cycle: number;
  /** #1851: the "Devolver toda la cuenta" it is part of; absent (or null) for one of its own. */
  whole_bill_id?: string;
}

const isCents = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** The refund a `dish_refunded` event says, or null: another kind, or `data` the contract does not read. */
const DATA_KEYS: ReadonlySet<string> = new Set([
  'payment_id',
  'shift_id',
  'items',
  'amount',
  'tip',
  'cycle',
  'whole_bill_id',
]);

export function refundData(event: OrderEvent): RefundData | null {
  if (event.kind !== 'dish_refunded') return null;
  const d = (event.data ?? {}) as Partial<Record<keyof RefundData, unknown>>;
  // skeptic review round 1: the contract's model refuses any other key, as the server does
  if (Object.keys(d).some((key) => !DATA_KEYS.has(key))) return null;
  const { payment_id, shift_id, items, amount, cycle } = d;
  // review round 2: a missing tip is 0; a null one is unreadable, as on the server
  const tip = d.tip === undefined ? 0 : d.tip;
  // #1851: a whole-bill refund's id, in its canonical spelling; null or absent: none
  const whole = d.whole_bill_id ?? null;
  if (whole !== null && (typeof whole !== 'string' || !UUID.test(whole))) return null;
  if (
    typeof payment_id !== 'string' ||
    !UUID.test(payment_id) ||
    typeof shift_id !== 'string' ||
    !UUID.test(shift_id) ||
    !Array.isArray(items) ||
    items.length < 1 ||
    items.length > MAX_ITEMS ||
    !isCents(amount) ||
    !isCents(tip) ||
    typeof cycle !== 'number' ||
    !Number.isInteger(cycle) ||
    cycle < 0 ||
    cycle > MAX_COUNT
  ) {
    return null;
  }
  const rows: RefundData['items'] = [];
  for (const raw of items as (Partial<Record<'line_id' | 'qty', unknown>> | null)[]) {
    if (raw === null || typeof raw !== 'object') return null;
    if (Object.keys(raw).some((key) => key !== 'line_id' && key !== 'qty')) return null;
    const qty = micro(raw.qty);
    if (typeof raw.line_id !== 'string' || !UUID.test(raw.line_id)) return null;
    if (typeof raw.qty !== 'string' || qty === null || qty <= 0n) return null;
    rows.push({ line_id: raw.line_id, qty: raw.qty });
  }
  const read: RefundData = { payment_id, shift_id, items: rows, amount, tip, cycle };
  return whole === null ? read : { ...read, whole_bill_id: whole };
}

/** A standing dish refund of an order: its event, what it says, and the rule's view of it. */
export interface Refund {
  event: OrderEvent;
  data: RefundData;
  computed: number;
  over: boolean;
}

export function factsOf(order: Order): {
  lines: Map<string, LineFact>;
  payments: Map<string, PaymentFact>;
} {
  return {
    lines: new Map(
      (order.lines ?? []).map((l) => [
        l.id,
        { qty: l.qty, net: l.amounts.net, live: counts(l), free: courtesyUnitsOf(l) ?? 0 },
      ]),
    ),
    payments: new Map(
      (order.payments ?? []).map((p) => [
        p.id,
        { amount: p.amount, tip: p.tip ?? 0, reversed: p.reversal != null },
      ]),
    ),
  };
}

const atOf = (event: OrderEvent): number => Date.parse(event.at);

function parsedRefunds(order: Order): { event: OrderEvent; data: RefundData }[] {
  return (order.events ?? []).flatMap((event) => {
    const data = refundData(event);
    return data === null ? [] : [{ event, data }];
  });
}

/** The order's readable refunds as the rule reads them. */
export function askedOf(order: Order): Asked[] {
  return parsedRefunds(order).map(({ event, data }) => ({
    id: event.id,
    atMs: atOf(event),
    paymentId: data.payment_id,
    items: data.items.map((i) => ({ lineId: i.line_id, qty: i.qty })),
    amount: data.amount,
    tip: data.tip,
    whole: data.whole_bill_id ?? null,
  }));
}

/** #1851: what the order's refunds took of each line, the dishes of a whole bill once. */
function takenOf(order: Order): Map<string, bigint> {
  const asked = askedOf(order);
  if (asked.length === 0) return new Map<string, bigint>();
  const { lines, payments } = factsOf(order);
  return work(lines, payments, asked).done;
}

/** The order's dish refunds the contract reads, by (`at`, id), each with the rule's view of it. */
export function standingRefunds(order: Order): Refund[] {
  const parsed = parsedRefunds(order);
  if (parsed.length === 0) return [];
  const { lines, payments } = factsOf(order);
  const worked = new Map(workOut(lines, payments, askedOf(order)).map((w) => [w.id, w]));
  return parsed
    .map(({ event, data }) => ({
      event,
      data,
      computed: worked.get(event.id)?.computed ?? 0,
      over: worked.get(event.id)?.over ?? true,
    }))
    .sort((a, b) => atOf(a.event) - atOf(b.event) || (a.event.id < b.event.id ? -1 : 1));
}

/**
 * #1787: what the order's dish refunds gave back of the bill and what it is worth now, or null
 * when it has none: the stored amounts of every refund the order holds, over ones included, as
 * the server's corte sums them (`ShiftReport.dish_refunds`). The closed account and the receipt
 * reprinted after a refund both show these figures. `review`: a refund is over (the server flags
 * the order `sync_conflict` and its corte says "revisar"), so the screen says so too.
 */
export function billNow(order: Order): (BillAfterRefunds & { review: boolean }) | null {
  const refunds = standingRefunds(order);
  const after = billAfterRefunds(
    order.totals.total,
    refunds.map((r) => r.data.amount as Centavos),
  );
  return after === null ? null : { ...after, review: refunds.some((r) => r.over) };
}

/** One dish a refund can still name: the line, the units left (whole ones), and how it is taken. */
export interface RefundableLine {
  lineId: string;
  /** Whole units left of a line sold by the unit; 1 for a weighed or fractional line, untouched. */
  unitsLeft: number;
  /** A line sold by weight or with a fractional quantity: refunded whole, never in parts. */
  whole: boolean;
  /** The quantity a refund of the whole of what is left names, as a decimal string. */
  qtyLeft: string;
}

export function qtyText(value: bigint): string {
  const whole = value / SCALE;
  const decimals = (value % SCALE).toString().padStart(6, '0').replace(/0+$/, '');
  return decimals === '' ? whole.toString() : `${whole.toString()}.${decimals}`;
}

/** Each live dish of `order` with something left to refund, in the order's order. */
// TODO: #1750 leave out the units a courtesy freed once the paid ones are refunded.
export function refundableLines(order: Order): RefundableLine[] {
  const taken = takenOf(order);
  const out: RefundableLine[] = [];
  for (const line of order.lines ?? []) {
    const qty = micro(line.qty);
    if (!counts(line) || qty === null || qty <= 0n) continue;
    const done = taken.get(line.id) ?? 0n;
    if (isWhole(qty)) {
      const left = qty - done;
      if (left <= 0n || !isWhole(left)) continue;
      out.push({ lineId: line.id, unitsLeft: unitsOf(left), whole: false, qtyLeft: qtyText(left) });
    } else if (done === 0n) {
      out.push({ lineId: line.id, unitsLeft: 1, whole: true, qtyLeft: qtyText(qty) });
    }
  }
  return out;
}

/**
 * What a new refund of `items` is worth on `order` after its standing refunds (a device asks this
 * before it writes one), or null when the dishes do not allow it.
 */
export function refundAmount(
  order: Order,
  items: readonly { lineId: string; qty: string }[],
): number | null {
  const { lines } = factsOf(order);
  const done = takenOf(order);
  let total = 0;
  for (const item of items) {
    const line = lines.get(item.lineId);
    const qty = micro(item.qty);
    const qtyLine = line === undefined ? null : micro(line.qty);
    if (line === undefined || qty === null || qtyLine === null) return null;
    const share = unitShare(line, qtyLine, done.get(item.lineId) ?? 0n, qty);
    if (share === null) return null;
    total += share;
    done.set(item.lineId, (done.get(item.lineId) ?? 0n) + qty);
  }
  return total;
}

/** When the payment's tip was first given back by a dish refund (by `at`, then id), or null. */
export function tipRefundedAt(order: Order, paymentId: string): string | null {
  // security review round 1: only the whole tip counts; a part is over and stays owed
  const tip = (order.payments ?? []).find((p) => p.id === paymentId)?.tip ?? 0;
  for (const r of standingRefunds(order)) {
    if (r.data.payment_id === paymentId && r.data.tip > 0 && r.data.tip === tip) {
      return r.event.at;
    }
  }
  return null;
}

/** What is left on a payment to give back (amount and tip, less its refunds); 0 once reversed. */
export function paymentLeft(order: Order, paymentId: string): number {
  const pay = (order.payments ?? []).find((p) => p.id === paymentId);
  if (pay === undefined || pay.reversal != null) return 0;
  let left = pay.amount + (pay.tip ?? 0);
  for (const r of standingRefunds(order)) {
    if (r.data.payment_id === paymentId) left = Math.max(0, left - r.data.amount - r.data.tip);
  }
  return left;
}
