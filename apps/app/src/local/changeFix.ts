import type { Centavos, ChangeFix, Order, OrderEvent, Payment } from '@tamal/api-client';

/**
 * #1810 (proposed, recommended default "corregir-cambio"): the tablet's twin of
 * `tamal_pos_core.change_fix`. "Corregir cambio" on a paid cash sale is a `change_corrected`
 * event naming the payment, its shift and the change the guest really got; the payment is never
 * rewritten. Every number is read from the order's own documents, so any order of arrival ends
 * the same. Both sides pass `packages/api-contracts/vectors/shift_report.json`.
 *
 * - A correction counts when the server did not mark it (`unproven`), its data reads, its payment
 *   is a cash payment of the order taken into the drawer (not a waiter's cash at the table) and
 *   it names the payment's own shift.
 * - Per payment, the counted one with the latest (`at` to the millisecond, id) stands.
 * - It moves the drawer that counts the payment by the payment's `change` less the change given.
 */

/** The `reason_code` the app writes on a `change_corrected` event. */
export const FIX_REASON = 'change_fix';

// lowercase only: the server's reader compares the canonical spelling
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_CENTS = Number.MAX_SAFE_INTEGER;
const MAX_COUNT = 9999;
const KEYS: ReadonlySet<string> = new Set(['payment_id', 'shift_id', 'change_given', 'cycle']);
/** The most rows a corte lists (`SHIFT_REPORT_LIST_MAX`). */
const LIST_MAX = 50;
/** Ranks a marked row before any counted one (each difference is below 2^54). */
const MARKED_FIRST = 1n << 60n;

/** What a `change_corrected` event says. */
export interface FixData {
  payment_id: string;
  shift_id: string;
  change_given: number;
  /** The order's `reopen_count` when it was made; a manager's proof signs it. */
  cycle: number;
}

/**
 * What the event says, or null: another kind, or data the contract does not read (a missing,
 * extra or non-canonical field, a change that is not a whole number of centavos from 0 up, a
 * cycle that is not a whole number from 0 to 9999).
 */
export function fixData(event: OrderEvent): FixData | null {
  if (event.kind !== 'change_corrected') return null;
  const d = (event.data ?? {}) as Record<string, unknown>;
  if (Object.keys(d).some((key) => !KEYS.has(key))) return null;
  const { payment_id, shift_id, change_given, cycle } = d;
  if (
    typeof payment_id !== 'string' ||
    !UUID.test(payment_id) ||
    typeof shift_id !== 'string' ||
    !UUID.test(shift_id) ||
    typeof change_given !== 'number' ||
    !Number.isSafeInteger(change_given) ||
    change_given < 0 ||
    change_given > MAX_CENTS ||
    typeof cycle !== 'number' ||
    !Number.isInteger(cycle) ||
    cycle < 0 ||
    cycle > MAX_COUNT
  ) {
    return null;
  }
  return { payment_id, shift_id, change_given, cycle };
}

/** A payment whose change can be corrected: cash into the drawer (not a waiter's at the table). */
export function fixable(payment: Pick<Payment, 'method' | 'at_table'>): boolean {
  return payment.method === 'cash' && payment.at_table !== true;
}

/** A correction of an order: its event, what it says, the payment it names. */
export interface Fix {
  event: OrderEvent;
  data: FixData;
  payment: Payment;
  /** What the drawer holds more than the payment says (below 0: less). */
  difference: number;
}

/** The instant to the whole millisecond, as the server compares it (`instant_ms`). */
const atMs = (event: OrderEvent): number => {
  const read = Math.floor(Date.parse(event.at));
  return Number.isNaN(read) ? Number.MIN_SAFE_INTEGER : read;
};

/** Later than: by (`at` in ms, then the event's id as text). */
const later = (a: OrderEvent, b: OrderEvent): boolean =>
  atMs(a) > atMs(b) || (atMs(a) === atMs(b) && a.id > b.id);

/** The corrections whose data reads and that name a fixable payment of the order in its own shift. */
function aimed(order: Order): Fix[] {
  const payments = new Map((order.payments ?? []).map((p) => [p.id, p]));
  const found: Fix[] = [];
  for (const event of order.events ?? []) {
    const data = fixData(event);
    if (data === null) continue;
    const payment = payments.get(data.payment_id);
    if (payment === undefined || !fixable(payment) || data.shift_id !== payment.shift_id) continue;
    found.push({
      event,
      data,
      payment,
      difference: (payment.change ?? 0) - data.change_given,
    });
  }
  return found;
}

/** By payment id, the correction that counts: the latest of the ones the server did not mark. */
export function standingFixes(order: Order): Map<string, Fix> {
  const standing = new Map<string, Fix>();
  for (const fix of aimed(order)) {
    if (fix.event.unproven === true) continue;
    const held = standing.get(fix.payment.id);
    if (held === undefined || later(fix.event, held.event)) standing.set(fix.payment.id, fix);
  }
  return standing;
}

/** The counted correction of one payment, or null. */
export function standingFixOf(order: Order, paymentId: string): Fix | null {
  return standingFixes(order).get(paymentId) ?? null;
}

/** What the counted corrections of the payments in `counted` add to the drawer that counts them. */
export function drawerChangeFixed(orders: readonly Order[], counted: ReadonlySet<string>): number {
  let sum = 0;
  for (const order of orders) {
    for (const [paymentId, fix] of standingFixes(order)) {
      if (counted.has(paymentId)) sum += fix.difference;
    }
  }
  return sum;
}

/**
 * The corte rows of the drawer that counts `payments`: each payment's standing correction and
 * every marked one (`counted` false, difference 0), by (`at`, id).
 */
export function changeFixRows(
  orders: readonly Order[],
  payments: ReadonlySet<string>,
): ChangeFix[] {
  const rows: ChangeFix[] = [];
  for (const order of orders) {
    const standing = new Set([...standingFixes(order).values()].map((fix) => fix.event.id));
    for (const fix of aimed(order)) {
      if (!payments.has(fix.payment.id)) continue;
      const marked = fix.event.unproven === true;
      if (!standing.has(fix.event.id) && !marked) continue; // replaced by a later correction
      rows.push({
        order_id: order.id,
        folio: order.folio,
        event_id: fix.event.id,
        payment_id: fix.payment.id,
        change: (fix.payment.change ?? 0) as Centavos,
        change_given: fix.data.change_given as Centavos,
        difference: (marked ? 0 : fix.difference) as Centavos,
        by: fix.event.by,
        authorized_by: fix.event.authorized_by ?? null,
        at: fix.event.at,
        counted: !marked,
      });
    }
  }
  return rows.sort(
    (a, b) =>
      atMs({ at: a.at } as OrderEvent) - atMs({ at: b.at } as OrderEvent) ||
      (a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0),
  );
}

/**
 * At most `LIST_MAX` rows, kept as the server's `_kept` does: the marked ones first, then the
 * biggest difference either way (the earlier row of two equal ones), still in their own order.
 */
export function keptChangeFixes(rows: readonly ChangeFix[]): ChangeFix[] {
  if (rows.length <= LIST_MAX) return [...rows];
  const ranked = rows
    .map((row, i) => ({
      i,
      size: (row.counted === false ? MARKED_FIRST : 0n) + BigInt(Math.abs(row.difference)),
    }))
    .sort((a, b) => (a.size === b.size ? a.i - b.i : a.size > b.size ? -1 : 1));
  const keep = new Set(ranked.slice(0, LIST_MAX).map((r) => r.i));
  return rows.filter((_, i) => keep.has(i));
}

/** The sum of the differences the corte prints as "Cambio corregido" (a counted row's). */
export function changeFixedSum(rows: readonly ChangeFix[]): number {
  return rows.reduce((sum, row) => sum + row.difference, 0);
}
