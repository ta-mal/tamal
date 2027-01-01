import type {
  CashMovement,
  Centavos,
  DenominationCount,
  HandInLeft,
  Location,
  Order,
  Payment,
  Shift,
  ShiftClose,
} from '@tamal/api-client';
import { cashDifference, countedCash, negateCentavos, sumCentavos } from '@tamal/money';
import { HAND_IN_REASON, TIP_PAYOUT_REASON } from '@tamal/tickets';
import { drawerChangeFixed } from './changeFix';
import { CLOCK_SKEW_MS } from './copyOf';
import { atTable, COVERS_MAX, type PendingHandIn, tableCash } from './handIn';
import { type Actor, businessDate, PosError, uuidv7 } from './orderDocs';
import { countedAgainst, movementEffect, standingFloat } from './shiftRules';
import { uncountedCorrections } from './uncountedCorrections';

/**
 * The cash shift of a drawer as pure functions (contract 03 section 5.1 rules 6 and 7, money
 * rule 14): open it with a float, add movements that are never rewritten (a mistake is a new
 * `correction` that points at it), close it with a count. `shiftStore.ts` saves the results.
 * Every sum goes through `@tamal/money`; nothing here adds an amount by hand.
 */

const MAX_NOTE = 500;

function cents(value: number, what: string, min: number): Centavos {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new PosError(
      'invalid_amount',
      `${what} must be a whole number of centavos from ${String(min)}`,
    );
  }
  return value as Centavos;
}

const iso = (ms: number) => new Date(ms).toISOString();

function cleanNote(note: string | null | undefined): string | null {
  const text = note?.trim() ?? '';
  // The contract counts characters, not UTF-16 units: cut by code point, never inside an emoji.
  return text === '' ? null : Array.from(text).slice(0, MAX_NOTE).join('');
}

export interface OpenShiftInput {
  location: Pick<Location, 'id' | 'timezone' | 'business_day_cutoff'>;
  openingFloat: number;
}

export function openShift(input: OpenShiftInput, actor: Actor): Shift {
  const float = cents(input.openingFloat, 'the opening float', 0);
  const opened = iso(actor.now);
  return {
    id: uuidv7(actor.now),
    location_id: input.location.id,
    device_id: actor.deviceId,
    business_date: businessDate(
      opened,
      input.location.timezone,
      input.location.business_day_cutoff,
    ),
    opened_at: opened,
    opened_by: actor.by,
    opening_float: float,
    status: 'open',
    close: null,
    updated_at: opened,
    flags: [],
  };
}

/** TM-2258: `Shift.float_corrections` holds at most this many (`FLOAT_CORRECTIONS_MAX`). */
export const FLOAT_CORRECTIONS_MAX = 20;

/**
 * TM-2258: whether Caja offers "Corregir" on the shift: open, no resolution (the office's
 * clearance of the float wins over any correction) and under the limit. `correctFloat` refuses
 * the same cases.
 */
export function mayCorrectFloat(shift: Shift): boolean {
  return (
    shift.status === 'open' &&
    shift.resolution == null &&
    (shift.float_corrections ?? []).length < FLOAT_CORRECTIONS_MAX
  );
}

export interface FloatFixInput {
  /** The right opening float, in centavos (0 is a float). */
  openingFloat: number;
  /** Why, as typed or picked ("Error de captura"). */
  reason: string;
}

/**
 * TM-2258 ("fondo-corregir"): the open shift with one more correction of its opening float, a
 * fact added by id (made here) and never rewritten; the shift's own `opening_float` stays as
 * opened. It is no cash movement: the corte sums from the float that stands (`standingFloat`).
 * The caller puts the manager and proof on it when `actor.by` may not correct alone.
 */
export function correctFloat(shift: Shift, input: FloatFixInput, actor: Actor): Shift {
  if (shift.status !== 'open') throw new PosError('shift_closed', 'the shift is closed already');
  // A resolution always wins over corrections (`standingFloat`): the office fixed the float
  if (shift.resolution != null) {
    throw new PosError('float_resolved', 'a person already cleared this shift float');
  }
  const float = cents(input.openingFloat, 'the opening float', 0);
  const reason = cleanNote(input.reason);
  if (reason === null) throw new PosError('invalid', 'a correction says why');
  const held = shift.float_corrections ?? [];
  if (held.length >= FLOAT_CORRECTIONS_MAX) {
    throw new PosError('float_corrections_full', 'this shift has all the corrections it may hold');
  }
  const at = iso(actor.now);
  return {
    ...shift,
    updated_at: at,
    float_corrections: [
      ...held,
      { id: uuidv7(actor.now), at, by: actor.by, opening_float: float, reason, flags: [] },
    ],
  };
}

export interface MovementInput {
  shiftId: string;
  /** #1502: `write_off` only with `fromStaffId` and `fromShiftId` (`WRITE_OFF_REASONS`). */
  kind: 'cash_in' | 'cash_out' | 'withdrawal' | 'write_off';
  amount: number;
  reasonCode: string;
  note?: string | null;
  /** #1449: only a `cash_in`: the waiter whose cash at the table this receives ("Recibir"). */
  fromStaffId?: string | null;
  /** #1475: only with `fromStaffId`: the payments of hers this receives (may be empty). */
  coversPaymentIds?: string[] | null;
  /** #1487: only with `fromStaffId` and no `coversPaymentIds`: the closed shift whose left cash
   * this receives in this (later) shift. #1511: with `coversPaymentIds`, the other OPEN shift her
   * tablet charged that cash into (`isCrossReceipt`). */
  fromShiftId?: string | null;
}

/**
 * #1475 (proposed): the receipts of a waiter's "Recibir": one `cash_in` for all she still owes,
 * naming the payments it covers, so a refund after it reads right. More than `COVERS_MAX`
 * payments are received in several, each worth its own payments, the last with what earlier
 * receipts fell short of. When a receipt from before v0.93.0 (naming none) already received from
 * her in this shift, the new one names none either: both are then counted by their amounts.
 * #1511: `fromShiftId` is the other open shift the cash was charged in (`isCrossReceipt`): its
 * receipts always name the payments.
 */
export function handInReceipts(
  shiftId: string,
  hand: PendingHandIn,
  actor: Actor,
  fromShiftId: string | null = null,
): [CashMovement, ...CashMovement[]] {
  const one = (amount: number, covers: string[] | null): CashMovement =>
    recordMovement(
      {
        shiftId,
        kind: 'cash_in',
        amount,
        reasonCode: HAND_IN_REASON,
        fromStaffId: hand.staffId,
        coversPaymentIds: covers,
        fromShiftId,
      },
      actor,
    );
  if (hand.legacy && fromShiftId === null) return [one(hand.pending, null)];
  const chunks: { id: string; amount: Centavos }[][] = [];
  for (let i = COVERS_MAX; i < hand.uncovered.length; i += COVERS_MAX) {
    chunks.push(hand.uncovered.slice(i, i + COVERS_MAX));
  }
  const worth = (chunk: { amount: Centavos }[]): number => chunk.reduce((a, p) => a + p.amount, 0);
  const short = hand.pending - worth(hand.uncovered);
  const first = hand.uncovered.slice(0, COVERS_MAX);
  const last = chunks.length;
  const receipt = (chunk: { id: string; amount: Centavos }[], i: number): CashMovement =>
    one(
      worth(chunk) + (i === last ? short : 0),
      chunk.map((p) => p.id),
    );
  return [receipt(first, 0), ...chunks.map((chunk, i) => receipt(chunk, i + 1))];
}

/**
 * #1576 (proposed, recommended default "propina-tuya"): the payouts of a waiter's card tips at her
 * "Recibir": one `tip_payout` naming her and the card payments whose tips it pays, out of the
 * drawer. More than `COVERS_MAX` payments are paid in several. None when nothing is owed.
 */
export function tipPayouts(
  shiftId: string,
  staffId: string,
  owed: readonly { id: string; tip: Centavos }[],
  actor: Actor,
): CashMovement[] {
  const out: CashMovement[] = [];
  for (let i = 0; i < owed.length; i += COVERS_MAX) {
    const chunk = owed.slice(i, i + COVERS_MAX);
    const amount = chunk.reduce((a, p) => a + p.tip, 0);
    if (amount <= 0) continue;
    out.push({
      id: uuidv7(actor.now),
      shift_id: shiftId,
      kind: 'tip_payout',
      amount: cents(amount, 'the amount', 1),
      reason_code: TIP_PAYOUT_REASON,
      from_staff_id: staffId,
      covers_payment_ids: chunk.map((p) => p.id),
      created_at: iso(actor.now),
      created_by: actor.by,
      device_id: actor.deviceId,
    });
  }
  return out;
}

export function recordMovement(input: MovementInput, actor: Actor): CashMovement {
  if (!['cash_in', 'cash_out', 'withdrawal', 'write_off'].includes(input.kind)) {
    throw new PosError('invalid', 'a correction is made with correctMovement');
  }
  if (input.reasonCode.trim() === '') throw new PosError('reason_required', 'a reason is needed');
  if (input.fromStaffId != null && input.kind !== 'cash_in' && input.kind !== 'write_off') {
    throw new PosError('invalid', 'only a cash in can receive a waiter’s cash');
  }
  if (input.kind === 'write_off' && (input.fromStaffId == null || input.fromShiftId == null)) {
    throw new PosError('invalid', 'a write-off names the waiter and the closed shift');
  }
  if (input.coversPaymentIds != null && input.fromStaffId == null) {
    throw new PosError('invalid', 'only a waiter’s receipt names the payments it covers');
  }
  if (
    input.fromShiftId != null &&
    (input.fromStaffId == null ||
      // #1511: with the payments it covers, a cash in of another open shift's cash
      (input.coversPaymentIds != null && input.kind !== 'cash_in') ||
      input.fromShiftId === input.shiftId)
  ) {
    throw new PosError('invalid', 'a receipt of a closed shift’s cash names her and another shift');
  }
  const note = cleanNote(input.note);
  return {
    id: uuidv7(actor.now),
    shift_id: input.shiftId,
    kind: input.kind,
    amount: cents(input.amount, 'the amount', 1),
    reason_code: input.reasonCode,
    ...(input.fromStaffId == null ? {} : { from_staff_id: input.fromStaffId }),
    ...(input.coversPaymentIds == null ? {} : { covers_payment_ids: input.coversPaymentIds }),
    ...(input.fromShiftId == null ? {} : { from_shift_id: input.fromShiftId }),
    ...(note === null ? {} : { note }),
    created_at: iso(actor.now),
    created_by: actor.by,
    device_id: actor.deviceId,
  };
}

/** What a movement does to the drawer: in is plus, out and withdrawal minus, a correction as typed. */
export function signedEffect(movement: Pick<CashMovement, 'kind' | 'amount'>): number {
  return movementEffect(movement);
}

/**
 * A correction for `original`: the person types the amount that was right, and the entry is
 * the difference from what stands now (the original plus the corrections already made).
 */
export function correctMovement(
  original: CashMovement,
  corrections: readonly CashMovement[],
  input: { rightAmount: number; reasonCode: string; note?: string | null },
  actor: Actor,
): CashMovement {
  if (original.kind === 'correction') {
    throw new PosError('invalid', 'a correction is fixed by correcting the movement it points at');
  }
  // #1502: a write-off is in no drawer, so a correction (a signed effect on the drawer) cannot fix it
  if (original.kind === 'write_off') {
    throw new PosError('invalid', 'a write-off moves no drawer, so it is never corrected');
  }
  // #1576: a payout of a waiter's card tips is the cash that went to her; a correction would
  // leave her tips paid with no cash out, so it is never corrected (the count shows a mistake)
  if (original.kind === 'tip_payout') {
    throw new PosError('invalid', 'a payout of card tips is never corrected');
  }
  if (input.reasonCode.trim() === '') throw new PosError('reason_required', 'a reason is needed');
  const right = cents(input.rightAmount, 'the amount', 0);
  const standing = sumCentavos([
    signedEffect(original) as Centavos,
    ...corrections.filter((c) => c.corrects_id === original.id).map((c) => c.amount),
  ]);
  const rightEffect = original.kind === 'cash_in' ? right : negateCentavos(right);
  const change = sumCentavos([rightEffect, negateCentavos(standing)]);
  if (change === 0)
    throw new PosError('nothing_to_correct', 'nothing to correct: the amount already stands');
  const note = cleanNote(input.note);
  return {
    id: uuidv7(actor.now),
    shift_id: original.shift_id,
    kind: 'correction',
    amount: cents(change, 'the correction', Number.MIN_SAFE_INTEGER),
    reason_code: input.reasonCode,
    ...(note === null ? {} : { note }),
    corrects_id: original.id,
    created_at: iso(actor.now),
    created_by: actor.by,
    device_id: actor.deviceId,
  };
}

/**
 * Money rule 14: the float, the cash payments of this shift (amount and tip; the change given
 * back is not in `amount`), and the movements. A reversed payment and other methods are out.
 */
export function expectedCash(
  shift: Pick<Shift, 'id' | 'opening_float' | 'device_id'>,
  payments: readonly Payment[],
  movements: readonly CashMovement[],
  /** #1810: the orders of these payments, whose "Corregir cambio" move the drawer. */
  orders: readonly Order[] = [],
): Centavos {
  const live = payments.filter((p) => p.shift_id === shift.id && (p.reversal ?? null) === null);
  const back = payments.filter((p) => p.shift_id === shift.id && (p.reversal ?? null) !== null);
  // #1449: a waiter's cash counts once the cashier receives it
  const cash = live.filter((p) => p.method === 'cash' && !atTable(p));
  const own = movements.filter((m) => m.shift_id === shift.id);
  const fixes = uncountedCorrections(own); // #1758, #1760: one that corrects nothing here
  return sumCentavos([
    shift.opening_float,
    ...cash.flatMap((p) => [p.amount, p.tip ?? (0 as Centavos)]),
    // #1810 (proposed, "corregir-cambio"): the change its cashier really gave on those payments
    drawerChangeFixed(orders, new Set(live.map((p) => p.id))) as Centavos,
    ...own.filter((m) => !fixes.has(m.id)).map((m) => signedEffect(m) as Centavos),
    tableCash(shift, live, back, movements).takenBack,
  ]);
}

/** The clock tolerance of the server (`DEFAULT_CLOCK_SKEW_TOLERANCE`): further ahead is flagged. */
const SKEW_MS = CLOCK_SKEW_MS;

/**
 * Where a close or recount may be stamped to be no earlier than `wanted` (the newest payment
 * its sum has, #1028): at most the clock tolerance ahead of this tablet's now, so a payment
 * from a far-off clock cannot keep every later payment in this drawer. A payment time that
 * cannot be read arrives here as Infinity (`readMs`) and moves the close the full tolerance
 * (5 minutes) ahead; only a NaN `wanted` moves nothing. The server flags such a payment
 * `clock_skew` for a person to check.
 */
function notAfterSkew(wanted: number, now: number): number {
  if (Number.isNaN(wanted)) return Number.NEGATIVE_INFINITY;
  return Math.min(Math.ceil(wanted), now + SKEW_MS);
}

export interface RecountInput {
  counted: readonly DenominationCount[];
  reason: string;
  /** Cash taken into the drawer after the close that stands (`cashAfterClose`), added to what it was counted against. */
  lateCash: Centavos;
  /** The newest instant of that cash (`cashAfterClose`), in ms; the recount is stamped no earlier. */
  lateUntil: number;
}

/**
 * Counts a closed shift's drawer again (contract 03 section 5.1 rule 6): a later close of the same
 * shift by this person, with the new count and why. It is later than the close it follows and
 * than the standing recount, as the server needs; the server decides whether it stands.
 *
 * What the drawer should hold is what the close that stands was counted against
 * (`countedAgainst`), never summed again: the tablet drops a closed shift's orders after the
 * close, so a new sum would leave out the shift's cash sales. The cash taken into the drawer
 * after that close (`input.lateCash`, from `cashAfterClose`) is added, as the server's is (#1028).
 */
export function recountShift(shift: Shift, input: RecountInput, actor: Actor): Shift {
  if (shift.status !== 'closed' || shift.close == null) {
    throw new PosError('shift_not_closed', 'only a closed shift is counted again');
  }
  if ((shift.flags ?? []).includes('sync_conflict')) {
    throw new PosError('shift_held', 'a held shift is cleared by a manager before a recount');
  }
  if (shift.resolution?.counted_cash != null) {
    // A person fixed the count: the next value a device sends holds the shift again.
    throw new PosError('shift_resolved', 'a manager already fixed the count of this shift');
  }
  if (input.counted.length === 0) {
    throw new PosError('count_required', 'nothing counted: count the drawer before saving');
  }
  const reason = cleanNote(input.reason);
  if (reason === null) throw new PosError('reason_required', 'say why the drawer is counted again');
  // The recount that stands: the server's (`recount`), or this tablet's own, still in `close`.
  const standing =
    shift.recount?.close ?? (shift.close.recount_reason == null ? null : shift.close);
  if (standing !== null && standing.by !== actor.by) {
    // The server would hold the shift (contract 5.1 rule 6): say so before, not after.
    throw new PosError('recount_by_other', 'another person counted this drawer again already');
  }
  const against = countedAgainst(shift);
  if (against === null)
    throw new PosError('shift_not_closed', 'only a closed shift is counted again');
  // MoneyError past the cap: a recount never saves a sum it cannot stand behind (#970)
  const expected = sumCentavos([against, input.lateCash]);
  const counted = countedCash(input.counted);
  const latest = Math.max(
    Date.parse(shift.close.at),
    standing === null ? Number.NEGATIVE_INFINITY : Date.parse(standing.at),
  );
  // Known limit (contract 5.1 rule 6, #1030): a late payment counted here and reversed later
  // stays in the next recount.
  // Not before the late cash it counts (`lateUntil`): a payment stamped up to a close's `at` is
  // taken by it, so the next recount does not add it again (#1028)
  const at = iso(Math.max(actor.now, latest + 1, notAfterSkew(input.lateUntil, actor.now)));
  // The new close is the one that stands here: the old `recount` goes, or the corte would keep
  // reading it. A pull brings the server's own back.
  // #175: what it replaces stays in `received`, as the server keeps it, so the corte still prints
  // the first count beside the recount until that pull (the server ignores `received` on push).
  const kept = [...(shift.received ?? [])];
  const had = (close: ShiftClose) =>
    kept.some(
      (r) =>
        r.close != null &&
        Date.parse(r.close.at) === Date.parse(close.at) &&
        r.close.by === close.by &&
        r.close.counted_cash === close.counted_cash,
    );
  if (!had(shift.close)) {
    kept.push({ device_id: actor.deviceId, received_at: shift.close.at, close: shift.close });
  }
  if (shift.recount?.close != null && !had(shift.recount.close)) kept.push(shift.recount);
  return {
    ...shift,
    recount: null,
    received: kept,
    updated_at: at,
    close: {
      at,
      by: actor.by,
      counted: input.counted.map((c) => ({ denomination: c.denomination, count: c.count })),
      counted_cash: counted,
      expected_cash: expected,
      difference: cashDifference(counted, expected),
      opening_float: standingFloat(shift),
      recount_reason: reason,
      // #1474: what the first close left with the waiters stays: a recount counts the drawer only
      ...((shift.close.hand_ins_left ?? []).length === 0
        ? {}
        : { hand_ins_left: shift.close.hand_ins_left }),
    },
  };
}

export interface CloseInput {
  counted: readonly DenominationCount[];
  expected: number;
  note: string | null;
  /** The newest instant of a payment `expected` has, in ms (`latestCounted`). */
  notBefore?: number;
  /** #1474: the cash each waiter still holds at the table (`ShiftClose.hand_ins_left`). */
  handInsLeft?: readonly HandInLeft[];
}

export function closeShift(shift: Shift, input: CloseInput, actor: Actor): Shift {
  if (shift.status !== 'open') throw new PosError('shift_closed', 'the shift is closed already');
  // The screen disables the button, but the rule lives here: an empty count never closes a shift.
  if (input.counted.length === 0) {
    throw new PosError('count_required', 'nothing counted: count the drawer before closing');
  }
  const counted = countedCash(input.counted); // MoneyError when a count is out of range
  // Not before the newest payment its sum has (#1028): a waiter tablet's clock may run ahead of
  // this one, and the server reads a payment stamped up to the close as taken by it
  const at = iso(Math.max(actor.now, notAfterSkew(input.notBefore ?? -Infinity, actor.now)));
  const note = cleanNote(input.note);
  const left = (input.handInsLeft ?? []).filter((h) => h.amount > 0);
  return {
    ...shift,
    status: 'closed',
    updated_at: at,
    close: {
      at,
      by: actor.by,
      counted: input.counted.map((c) => ({ denomination: c.denomination, count: c.count })),
      counted_cash: counted,
      expected_cash: input.expected as Centavos,
      difference: cashDifference(counted, input.expected as Centavos),
      // the float `expected` was summed from (`shiftStore` sums with `standingFloat` too)
      opening_float: standingFloat(shift),
      ...(note === null ? {} : { note }),
      // #1474: set once with the close; nothing left leaves the field out. #1521: with her
      // payments and their worth when the caller lists them (`shiftStore` close)
      ...(left.length === 0
        ? {}
        : {
            hand_ins_left: left.map((h) => ({
              staff_id: h.staff_id,
              amount: h.amount,
              ...(h.payments == null
                ? {}
                : {
                    payments: h.payments.map((x) => ({
                      payment_id: x.payment_id,
                      amount: x.amount,
                    })),
                    short: h.short ?? (0 as Centavos),
                    spare: h.spare ?? (0 as Centavos),
                  }),
            })),
          }),
    },
  };
}
