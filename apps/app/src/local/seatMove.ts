import type { Check, Order, OrderLine } from '@tamal/api-client';
import { counts, MONEY_LIMITS } from '@tamal/money';
import { type Actor, instantOf, PosError, saved } from './orderDocs';
import { seatSplit, splitBySeat, unsplit } from './splitDocs';

/**
 * TM-2295 (proposed, recommended default, waiter loop r159, design 08 section 5.2): a dish rung on
 * the wrong seat moves to another seat from the line's own row, sent or not: tap the line, tap the
 * seat, 2 taps. No PIN: the seat charges nothing and never reaches the kitchen again (no re-send,
 * no void, the corte unchanged).
 *
 * The seat is a fact of the line with its own clock (`changed_at.seat`, contract section 5.1): the
 * later move wins, so any number of tablets end the same. In a split by dish or by seat the dish
 * goes to its new seat's check with it (the line's `check` fact, same instant): in a split by seat
 * with no payment yet the split is made again by seat (or undone, with fewer than two seats
 * left); once a payment exists, to the check that holds the new seat's dishes (none: refused). In
 * a split by dish it goes to that check when there is one, else only its seat changes.
 *
 * A cobro is never rewritten: refused, in words (`S.pos.errors.seat_move_*`), for a dish on a
 * check with a payment standing and for a new seat whose check has one. The server stores a move
 * another tablet made without seeing the cobro and never applies it
 * (`tamal_pos_core.seat_moves`).
 */

export type SeatMoveRefusal =
  'closed' | 'line_gone' | 'seat_invalid' | 'same_seat' | 'line_paid' | 'check_paid' | 'no_check';

export interface SeatMove {
  refused: SeatMoveRefusal | null;
  /** The check the dish goes to with its seat; null: it keeps its check. */
  check: string | null;
  /** True when the split by seat is made again after the move (no cobro stands). */
  resplit: boolean;
}

const CODES: Readonly<Record<SeatMoveRefusal, string>> = {
  closed: 'order_not_open',
  line_gone: 'seat_move_line_gone',
  seat_invalid: 'seat_move_invalid',
  same_seat: 'seat_move_same',
  line_paid: 'seat_move_line_paid',
  check_paid: 'seat_move_check_paid',
  no_check: 'seat_move_no_check',
};

const canonical = (id: string): string => id.toLowerCase();

function inSplit(order: Order): Check[] {
  return order.checks.filter((c) => c.in_split !== false);
}

/** The checks a payment that stands (not reversed) points at, in canonical form. */
function paidChecks(order: Order): Set<string> {
  return new Set(
    (order.payments ?? []).filter((x) => x.reversal == null).map((x) => canonical(x.check_id)),
  );
}

/**
 * The checks the dish is on: its check and its shares; in a split by seat a dish with no seat and
 * no share is every check's (money rule 10).
 */
function checksOfLine(order: Order, line: OrderLine): string[] {
  const shares = line.share_check_ids ?? [];
  if (order.split_mode === 'by_seat' && line.seat == null && shares.length === 0) {
    return inSplit(order).map((c) => c.id);
  }
  return [line.check_id, ...shares];
}

/**
 * The check of the split that holds the seat's dishes (those no other check shares), when they
 * are all on one; the dish that moves does not count. Null otherwise.
 */
export function seatCheck(order: Order, seat: number, movingId: string): string | null {
  const members = new Set(inSplit(order).map((c) => canonical(c.id)));
  const homes = new Map<string, string>();
  for (const line of order.lines ?? []) {
    if (canonical(line.id) === canonical(movingId) || !counts(line) || line.seat !== seat) continue;
    if ((line.share_check_ids ?? []).length > 0) continue;
    homes.set(canonical(line.check_id), line.check_id);
  }
  const [home] = [...homes.values()];
  return homes.size === 1 && home !== undefined && members.has(canonical(home)) ? home : null;
}

/** Whether the dish `lineId` may move to `seat`, or why not, and what moves with it. */
export function seatMoveOf(order: Order, lineId: string, seat: number): SeatMove {
  const no = (refused: SeatMoveRefusal): SeatMove => ({ refused, check: null, resplit: false });
  if (order.status !== 'open') return no('closed');
  const line = (order.lines ?? []).find((x) => canonical(x.id) === canonical(lineId));
  if (line === undefined || !counts(line)) return no('line_gone');
  if (!Number.isInteger(seat) || seat < 1 || seat > MONEY_LIMITS.maxCount)
    return no('seat_invalid');
  if (line.seat === seat) return no('same_seat');
  const split = order.split_mode === 'by_item' || order.split_mode === 'by_seat';
  if (!split) return { refused: null, check: null, resplit: false };
  const paid = paidChecks(order);
  if (checksOfLine(order, line).some((id) => paid.has(canonical(id)))) return no('line_paid');
  const home = seatCheck(order, seat, line.id);
  if (home !== null && paid.has(canonical(home))) return no('check_paid');
  if (order.split_mode === 'by_seat') {
    // With no payment at all (not even a reversed one, which pins its check) the split is free.
    if ((order.payments ?? []).length === 0) return { refused: null, check: null, resplit: true };
    if (home === null) return no('no_check');
  }
  const alone = (line.share_check_ids ?? []).length === 0;
  const moves = home !== null && (!alone || canonical(home) !== canonical(line.check_id));
  return { refused: null, check: moves ? home : null, resplit: false };
}

/** A clock 1 ms past every clock it replaces, or the device's time when that is later. */
function clockPast(before: readonly (string | null | undefined)[], now: number): string {
  const times = before.map((x) => (x == null ? Number.NaN : Date.parse(x)));
  const last = Math.max(...times.filter((t) => !Number.isNaN(t)), Number.NEGATIVE_INFINITY);
  return instantOf(Number.isFinite(last) ? Math.max(now, last + 1) : now);
}

/**
 * The dish `lineId` on `seat`, with the seat's clock; in a split, on its new seat's check too (see
 * the module's comment). Refused with a `PosError` whose code names the reason.
 */
export function moveSeat(order: Order, lineId: string, seat: number, actor: Actor): Order {
  const plan = seatMoveOf(order, lineId, seat);
  if (plan.refused !== null) {
    throw new PosError(CODES[plan.refused], `the dish cannot move to that seat: ${plan.refused}`);
  }
  const same = (line: { id: string }) => canonical(line.id) === canonical(lineId);
  const lines = (order.lines ?? []).map((line) => {
    if (!same(line)) return line;
    const moving = plan.check !== null;
    const clock = clockPast(
      [line.changed_at?.seat, ...(moving ? [line.changed_at?.check] : [])],
      actor.now,
    );
    return {
      ...line,
      seat,
      ...(moving ? { check_id: plan.check ?? line.check_id, share_check_ids: [] } : {}),
      changed_at: { ...line.changed_at, seat: clock, ...(moving ? { check: clock } : {}) },
    };
  });
  const moved = saved(order, instantOf(actor.now), { lines });
  if (!plan.resplit) return moved;
  // A split by seat with no cobro follows the seats: made again, or undone with one seat left.
  return seatSplit(moved) === null ? unsplit(moved, actor) : splitBySeat(moved, actor);
}
