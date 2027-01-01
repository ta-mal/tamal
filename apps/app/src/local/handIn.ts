import type { CashMovement, Centavos, Payment, Shift } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';

import { chainFixes } from './uncountedCorrections';
import { type HandInUsd, usdOfPayments } from './handInDollars';

/**
 * #1449 (proposed, recommended default "entrega-caja"): cash a waiter took at the table belongs to
 * the cashier's open shift once she hands it over. Until then it is in no drawer count (so in no
 * shortage); the cashier's "Recibir" is a `cash_in` that names her (`from_staff_id`), and that
 * moves it into the count. #1475, #1485 (proposed): the receipt names the payments it covers
 * (`covers_payment_ids`) and a reversal the device it was made on (`device_id`), so a refund reads
 * right. The server's rules: `tamal_pos_core.table_cash`.
 */

/** Cash a waiter took at the table and has not handed over: not in the drawer's count. */
export function atTable(payment: Pick<Payment, 'method' | 'at_table'>): boolean {
  return payment.method === 'cash' && payment.at_table === true;
}

/** The most payments one receipt names (`COVERS_MAX`): more are received in several. */
export const COVERS_MAX = 500;

export function fixesOf(movements: readonly CashMovement[]): Map<string, number> {
  const fixes = new Map<string, number>();
  for (const m of movements) {
    if (m.kind === 'correction' && m.corrects_id != null) {
      fixes.set(m.corrects_id, (fixes.get(m.corrects_id) ?? 0) + m.amount);
    }
  }
  return fixes;
}

/**
 * A receipt of a waiter's cash in its own shift. #1487: one that receives what a closed shift
 * left with her (`from_shift_id`) is plain cash in for the shift it is in (`receivedAfterClose`).
 */
function isReceipt(m: CashMovement): m is CashMovement & { from_staff_id: string } {
  return m.kind === 'cash_in' && m.from_staff_id != null && m.from_shift_id == null;
}

/**
 * #1511 (proposed, "cualquier-turno"): a receipt in one open shift of a waiter's cash she took
 * at the table in another open shift (`from_shift_id` with `covers_payment_ids`). Plain cash in
 * where it is; in the named shift the payments it covers are hers to hand over no more. Never a
 * receipt of a closed shift's left cash. The server's `is_cross_receipt`.
 */
export function isCrossReceipt(
  m: CashMovement,
): m is CashMovement & { from_staff_id: string; from_shift_id: string } {
  return (
    m.kind === 'cash_in' &&
    m.from_staff_id != null &&
    m.from_shift_id != null &&
    m.covers_payment_ids != null
  );
}

/**
 * #1511, #1524: a receipt of another open shift's cash, or a correction, that counts in the shift
 * it names: none of the server's `CROSS_HELD_BY` (`WRITE_OFF_HELD_BY`) on it. The server's
 * `cross_stands`.
 */
export function crossStands(movement: Pick<CashMovement, 'flags'>): boolean {
  return !(movement.flags ?? []).some((flag) => WRITE_OFF_HELD_BY.includes(flag));
}

/**
 * #1527 (proposed): a receipt of a closed corte's left cash, or a correction of one, that counts
 * in that closed corte: none of `WRITE_OFF_HELD_BY` on it. The server's `left_stands`.
 */
export const leftStands = crossStands;

/**
 * #1487 (proposed, "siguiente-turno"): what later shifts received from each waiter of what the
 * close of `shiftId` left with her: the `cash_in` movements of any shift that name it
 * (`from_shift_id`) plus the corrections that point at them, never below 0 per person. #1527: a
 * correction of such a receipt is a manager's too; a receipt or a correction the server held
 * (`leftStands` false) receives nothing here (it stays in its own drawer's count). The server's
 * `received_after_close`.
 */
export function receivedAfterClose(
  shiftId: string,
  movements: readonly CashMovement[],
): Map<string, number> {
  const fixes = fixesOf(movements.filter(leftStands));
  const got = new Map<string, number>();
  for (const m of movements) {
    if (m.kind !== 'cash_in' || m.from_shift_id !== shiftId || m.from_staff_id == null) continue;
    if (isCrossReceipt(m)) continue; // #1511: received while the shift was open
    if (!leftStands(m)) continue; // #1527: held as not a manager's
    got.set(m.from_staff_id, (got.get(m.from_staff_id) ?? 0) + m.amount + (fixes.get(m.id) ?? 0));
  }
  for (const [who, amount] of got) got.set(who, Math.max(0, amount));
  return got;
}

/**
 * #1502 (security review): a write-off the server flagged with one of these is not known to be a
 * manager's: it writes off nothing while the flag stands. The server's `WRITE_OFF_HELD_BY`.
 */
export const WRITE_OFF_HELD_BY: readonly string[] = [
  'identity_unverified',
  'permission_missing',
  'unknown_staff',
];

/** #1502: a `write_off` that writes off what it says: none of `WRITE_OFF_HELD_BY` on it. */
export function writeOffStands(movement: Pick<CashMovement, 'kind' | 'flags'>): boolean {
  return (
    movement.kind === 'write_off' &&
    !(movement.flags ?? []).some((flag) => WRITE_OFF_HELD_BY.includes(flag))
  );
}

/**
 * #1502 (proposed, "dar-por-perdido"): what managers wrote off of the cash the close of `shiftId`
 * left with each waiter: the standing `write_off` movements of any shift that name it
 * (`writeOffStands`). A write-off is never corrected: a correction that points at one counts for
 * nothing here. In no drawer. The server's `written_off_after_close`.
 */
export function writtenOffAfterClose(
  shiftId: string,
  movements: readonly CashMovement[],
): Map<string, number> {
  const got = new Map<string, number>();
  for (const m of movements) {
    if (!writeOffStands(m) || m.from_shift_id !== shiftId || m.from_staff_id == null) continue;
    got.set(m.from_staff_id, (got.get(m.from_staff_id) ?? 0) + m.amount);
  }
  return got;
}

type HandInLeftDoc = NonNullable<NonNullable<Shift['close']>['hand_ins_left']>[number];

/**
 * #1521 (proposed, recommended default "como-el-corte"): what the close of `shiftId` left with
 * the waiter of `left`, read now as the corte would: her listed payments (`HandInLeft.payments`)
 * less those other drawers' standing receipts cover (`isCrossReceipt`, `crossStands`), plus what
 * those receipts, their standing corrections applied, fell short of and what the shift's own
 * receipts fell short of (`short`), less what the own ones received above theirs (`spare`). A
 * late receipt takes off at most the worth of what it covers; a correction lowering one puts the
 * cash back. A close from before v0.100.0 (no `payments`) leaves `amount`. A correction counts
 * only in its receipt's shift (as the snapshot sends it); never more than `amount` plus what
 * standing corrections lowered those receipts by, and `amount` for a close that says more than
 * its payments and `short` could make (security review). The server's
 * `tamal_pos_core.left_cash.left_pending`.
 */
export function leftPending(
  shiftId: string,
  left: HandInLeftDoc,
  movements: readonly CashMovement[],
): number {
  if (left.payments == null) return left.amount;
  const worth = new Map(left.payments.map((x) => [x.payment_id, x.amount]));
  const all = cappedSum([...worth.values()]);
  const short = left.short ?? 0;
  if (left.amount > all + short) return left.amount;
  const aways = new Map<string, CashMovement>();
  for (const m of movements) {
    if (
      isCrossReceipt(m) &&
      m.from_shift_id === shiftId &&
      m.shift_id !== shiftId &&
      m.from_staff_id === left.staff_id &&
      crossStands(m)
    ) {
      aways.set(m.id, m);
    }
  }
  const fixes = movements.filter(
    (m) =>
      m.kind === 'correction' &&
      m.corrects_id != null &&
      aways.get(m.corrects_id)?.shift_id === m.shift_id &&
      crossStands(m),
  );
  const fixed = fixesOf(fixes);
  const lowered = fixes.reduce((a, m) => a + Math.max(0, 0 - m.amount), 0);
  const away = new Set(
    [...aways.values()].flatMap((r) => r.covers_payment_ids ?? []).filter((i) => worth.has(i)),
  );
  const awayWorth = cappedSum([...away].map((i) => worth.get(i) ?? (0 as Centavos)));
  let named = 0;
  // TODO: #1529 a receipt's corrected total no lower than 0
  for (const r of aways.values()) named += r.amount + (fixed.get(r.id) ?? 0);
  const gap = awayWorth - named;
  const fill = Math.min(left.spare ?? 0, Math.max(0, gap));
  const now = all - awayWorth + Math.max(0, short + gap - fill);
  return Math.max(0, Math.min(now, left.amount + lowered));
}

/**
 * #1521: by waiter, what the close of `shift` left with her, read now (`leftPending`). The
 * server's `left_by_close`.
 */
export function leftByClose(
  shift: Pick<Shift, 'id' | 'close'>,
  movements: readonly CashMovement[],
): Map<string, number> {
  const owed = new Map<string, number>();
  for (const h of shift.close?.hand_ins_left ?? []) {
    owed.set(h.staff_id, (owed.get(h.staff_id) ?? 0) + leftPending(shift.id, h, movements));
  }
  return owed;
}

/**
 * What the shift's cashier received from each person: the `cash_in` movements that name her plus
 * the corrections that point at them, never below 0 per person (`received_from`).
 */
export function receivedFrom(
  shiftId: string,
  movements: readonly CashMovement[],
): Map<string, number> {
  const mine = movements.filter((m) => m.shift_id === shiftId);
  // #1824 (security review round 4): through their chain, as the expected cash counts them
  const fixes = chainFixes(mine);
  const got = new Map<string, number>();
  for (const m of mine) {
    if (isReceipt(m)) {
      got.set(m.from_staff_id, (got.get(m.from_staff_id) ?? 0) + m.amount + (fixes.get(m.id) ?? 0));
    }
  }
  for (const [who, amount] of got) got.set(who, Math.max(0, amount));
  return got;
}

/** One waiter's cash at the table, in the shift's money, and what is still to hand over. */
export interface PendingHandIn {
  staffId: string;
  /** Cash she took at the table for sales (the counted, live payments); #1576: tips left out. */
  collected: Centavos;
  received: Centavos;
  /** What she still has to hand over, never below 0: what the cashier can receive now. */
  pending: Centavos;
  /** #1475: her payments in `pending` no receipt names yet (#1576: each worth its sale cash), by
   * id: what a "Recibir" covers. */
  uncovered: { id: string; amount: Centavos }[];
  /** A receipt from before v0.93.0 (no payments named) received from her in this shift. */
  legacy: boolean;
  /** #1522: what other open shifts' drawers received of her cash here, their standing
   * corrections applied: in their counts, already out of `pending`. */
  elsewhere: Centavos;
  /** #1521: her payments here the shift's own receipts do not cover, each with what it is worth
   * (above 0), by id: those in `uncovered` and those other drawers received. A close lists them
   * (`HandInLeft.payments`). */
  openPayments: { id: string; amount: Centavos }[];
  /** #1521: what the shift's own receipts received below the payments they cover. */
  short: Centavos;
  /** #1521: what they received above them that may make up another drawer's shortfall. */
  spare: Centavos;
  /** #1824: what the shift's own receipts covered of her payments reversed since: in this
   * drawer, which gives it back (the server's `WaiterCash.reverted`). */
  reverted: Centavos;
  /** TM-2105: the dollars among `uncovered`: what a "Recibir" takes in dollars (`handInMoves`). */
  usd: HandInUsd;
}

export interface TableCash {
  /** People by id as text (the order of the server's `hand_ins`). */
  hands: PendingHandIn[];
  /** What left the drawer again (0 or less, a signed effect): refunds the drawer paid. */
  takenBack: Centavos;
}

/**
 * #1576 (proposed, recommended default "propina-tuya"): what a waiter's cash at the table is worth
 * to the drawer: the cash for the sale (`amount`). Her cash tip is hers to keep, so it is never
 * handed over, received, taken back by a refund the drawer paid, or left with her by a close.
 * The server's `table_cash.hand_in_worth`.
 */
export const handInWorth = (p: Pick<Payment, 'amount'>): number => p.amount;
const value = handInWorth;

/**
 * `shiftRules.readMs` (kept here, as that module reads this one): an instant in milliseconds with
 * the microseconds the server keeps; one that cannot be read is `unreadable`.
 */
function readTime(iso: string, unreadable: number): number {
  const read = Date.parse(iso);
  if (Number.isNaN(read)) return unreadable;
  const finer = /^[^.]*\.\d{3}(\d{1,3})/.exec(iso)?.[1];
  return finer === undefined ? read : read + Number(`0.${finer}`);
}

/**
 * #1824 (reviews rounds 1 to 3): what one drawer gives back of one waiter's reversed cash at the
 * table (`reverted`, by payment id) that its receipts of her cash (`receipts`) received. A receipt
 * counts only for a reversed payment it names and made before that reversal; those receipts' cash
 * (corrections applied) goes first to the live payments they name (`live`), then to the reversed
 * ones; never more than their worth, never below 0. The server's `table_cash.given_back`.
 */
export function givenBack(
  receipts: readonly CashMovement[],
  reverted: ReadonlyMap<string, Payment>,
  live: ReadonlyMap<string, number>,
  fixes: ReadonlyMap<string, number>,
): number {
  // TODO: #1832 a live payment another drawer already received (a duplicate hand-in) takes none
  // of these receipts' cash
  const named = new Set<string>();
  const liveNamed = new Set<string>();
  let took = 0;
  for (const r of receipts) {
    const covers = r.covers_payment_ids ?? [];
    // a receipt whose time cannot be read is after every reversal, a reversal's before every receipt
    const made = readTime(r.created_at, Infinity);
    const before = covers.filter((id) => {
      const p = reverted.get(id);
      return p?.reversal != null && made < readTime(p.reversal.at, -Infinity);
    });
    if (before.length === 0) continue;
    for (const id of before) named.add(id);
    for (const id of covers) if (live.has(id)) liveNamed.add(id);
    // below 0 too, as `named` in `tableCash` reads it (skeptic review round 5)
    took += r.amount + (fixes.get(r.id) ?? 0);
  }
  let worth = 0;
  for (const id of named) {
    const p = reverted.get(id);
    if (p !== undefined) worth += value(p);
  }
  let liveWorth = 0;
  for (const id of liveNamed) liveWorth += live.get(id) ?? 0;
  return Math.min(worth, Math.max(0, took - liveWorth));
}

/**
 * #1824 (skeptic review round 2): what other open shifts' drawers received of her payments here
 * reversed since (`away`, not live): for each receiving shift, what it gives back (`givenBack`, as
 * `revertedReceivedHere` reads it there). The server's `table_cash._away_reverted`.
 */
function awayReverted(
  elsewhere: readonly CashMovement[],
  away: ReadonlySet<string>,
  mine: ReadonlyMap<string, number>,
  gone: ReadonlyMap<string, Payment>,
  awayFixes: ReadonlyMap<string, number>,
): number {
  const byShift = new Map<string, CashMovement[]>();
  for (const r of elsewhere) byShift.set(r.shift_id, [...(byShift.get(r.shift_id) ?? []), r]);
  const lost = new Map<string, Payment>();
  for (const id of away) {
    const p = gone.get(id);
    if (p !== undefined && !mine.has(id)) lost.set(id, p);
  }
  let total = 0;
  for (const rs of byShift.values()) total += givenBack(rs, lost, mine, awayFixes);
  return total;
}

/**
 * `table_cash`: each person's cash at the table in the shift, and what left its drawer again.
 * `inMoney` are the shift's counted payments; `reversedOut` the ones whose drawer is the shift
 * that were reversed out of its money (`reversedOutOf`). #1824 (proposed, "revertido-no-se-
 * entrega"): a reversed payment the shift's own receipts cover is in this drawer, which gives it
 * back (`reverted`); one no receipt here covers went back from her hand, whoever reversed it on
 * whatever register: hers no more, out of no drawer. A receipt from before v0.93.0 is counted by
 * its amount, as #1449 did. Sums are exact up to the money cap (`cappedSum`).
 */
export function tableCash(
  shift: Pick<Shift, 'id' | 'device_id'>,
  inMoney: readonly Payment[],
  reversedOut: readonly Payment[],
  movements: readonly CashMovement[],
): TableCash {
  const live = new Map<string, Map<string, number>>();
  const byId = new Map(inMoney.map((p) => [p.id, p]));
  for (const p of inMoney) {
    if (!atTable(p)) continue;
    const mine = live.get(p.created_by) ?? new Map<string, number>();
    mine.set(p.id, value(p));
    live.set(p.created_by, mine);
  }
  const out = new Map<string, Map<string, Payment>>();
  for (const p of reversedOut) {
    if (!atTable(p) || p.reversal == null) continue;
    const mine = out.get(p.created_by) ?? new Map<string, Payment>();
    mine.set(p.id, p);
    out.set(p.created_by, mine);
  }
  const ours = movements.filter((m) => m.shift_id === shift.id);
  // #1824 (security review round 4): the drawer's own corrections through their chain
  const fixes = chainFixes(ours);
  const receipts = new Map<string, CashMovement[]>();
  for (const m of ours) {
    if (!isReceipt(m)) continue;
    receipts.set(m.from_staff_id, [...(receipts.get(m.from_staff_id) ?? []), m]);
  }
  const got = receivedFrom(shift.id, ours);
  // #1511: what other open shifts' drawers received of her cash here, with their corrections;
  // #1524: a correction the server flagged as not a manager's changes nothing here
  const awayFixes = fixesOf(movements.filter(crossStands));
  const aways = new Map<string, CashMovement[]>();
  for (const m of movements) {
    if (!isCrossReceipt(m) || m.from_shift_id !== shift.id || m.shift_id === shift.id) continue;
    // one the server flagged as not a cashier's receives nothing here (`CROSS_HELD_BY`)
    // TODO: #1526 one this tablet made, not synced yet, counts before the server can flag it
    if (!crossStands(m)) continue;
    aways.set(m.from_staff_id, [...(aways.get(m.from_staff_id) ?? []), m]);
  }
  const people = [...new Set([...live.keys(), ...out.keys(), ...receipts.keys()])].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  let takenBack = 0;
  const hands = people.map((staffId): PendingHandIn => {
    const mine = live.get(staffId) ?? new Map<string, number>();
    const gone = out.get(staffId) ?? new Map<string, Payment>();
    const theirs = receipts.get(staffId) ?? [];
    const covered = new Set(
      theirs
        .flatMap((r) => r.covers_payment_ids ?? [])
        .filter((id) => mine.has(id) || gone.has(id)),
    );
    // #1824: a reversed payment a receipt here covers is in this drawer, which gives it back; one
    // no receipt here covers went back from her hand (it was never in a drawer), whoever
    // reversed it on whatever register. Read from the documents alone: any order ends the same.
    const refunded = new Map<string, number>();
    for (const [id, p] of gone) if (covered.has(id)) refunded.set(id, value(p));
    const amountOf = (r: CashMovement): number => r.amount + (fixes.get(r.id) ?? 0);
    const named = theirs
      .filter((r) => r.covers_payment_ids != null)
      .reduce((a, r) => a + amountOf(r), 0);
    // #1824 (reviews rounds 2 and 3): the drawer gives back only what its receipts made before the
    // reversal took in of those payments, after the live ones they name (`givenBack`, as
    // `revertedReceivedHere` reads another drawer's): the rest of a reversed payment went back
    // from her hand, so none of it is hers to hand over
    const reverted = new Map<string, Payment>();
    for (const [id, p] of gone) if (refunded.has(id)) reverted.set(id, p);
    const given = givenBack(theirs, reverted, mine, fixes);
    takenBack += given;
    // #1511: handed over in another open shift's drawer: hers no more. A payment this shift's
    // own receipt covers too is read as that receipt says (`duplicate_hand_in`).
    const elsewhere = aways.get(staffId) ?? [];
    const away = new Set(
      elsewhere
        .flatMap((r) => r.covers_payment_ids ?? [])
        .filter((id) => (mine.has(id) || gone.has(id)) && !covered.has(id)),
    );
    const held = new Map<string, number>();
    for (const [id, v] of mine) if (!covered.has(id) && !away.has(id)) held.set(id, v);
    const awayNamed = elsewhere.reduce((a, r) => a + r.amount + (awayFixes.get(r.id) ?? 0), 0);
    // #1824: one reversed since counts as far as each receiving drawer's receipts took it in (that
    // drawer gives that back, `revertedReceivedHere`); the rest went back from her hand
    let awayWorth = 0;
    for (const id of away) awayWorth += mine.get(id) ?? 0;
    awayWorth += awayReverted(elsewhere, away, mine, gone, awayFixes);
    const base = [...held.values()].reduce((a, b) => a + b, 0);
    let worth = given;
    for (const id of covered) worth += mine.get(id) ?? 0;
    const short = Math.max(0, worth - named);
    // #1511: what other drawers' receipts fell short of what they cover is still hers, and what
    // they received above it makes up `short`; a receipt here above what it covers first makes
    // up their shortfall (her cash received here after all); only a receipt that names none but
    // her payments here does (one naming a payment stored as drawer cash would count it twice)
    const awayGap = awayWorth - awayNamed;
    const clean = theirs.filter(
      (r) => r.covers_payment_ids?.every((id) => mine.has(id) || refunded.has(id)) === true,
    );
    const cleanIds = new Set(clean.flatMap((r) => r.covers_payment_ids ?? []));
    let cleanOver = clean.reduce((a, r) => a + amountOf(r), 0);
    for (const id of cleanIds) cleanOver -= (mine.get(id) ?? 0) + (refunded.get(id) ?? 0);
    const spare = Math.min(Math.max(0, named - worth), Math.max(0, cleanOver));
    const fill = Math.min(spare, Math.max(0, awayGap));
    // received above what it covers (a payment the server stored as drawer cash): taken back
    takenBack += Math.max(0, named - worth) - fill;
    const old = Math.max(
      0,
      theirs.filter((r) => r.covers_payment_ids == null).reduce((a, r) => a + amountOf(r), 0),
    );
    const used = Math.min(old, base);
    takenBack += old - used;
    return {
      staffId,
      collected: cappedSum([...mine.values()] as Centavos[]),
      received: (got.get(staffId) ?? 0) as Centavos,
      pending: cappedSum([(base - used + Math.max(0, short + awayGap - fill)) as Centavos]),
      uncovered: [...held.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([id, amount]) => ({ id, amount: amount as Centavos })),
      legacy: theirs.some((r) => r.covers_payment_ids == null),
      elsewhere: cappedSum([Math.max(0, awayNamed) as Centavos]),
      // #1521: what a close records, so a later receipt elsewhere is read as this corte
      openPayments: [...new Set([...mine.keys(), ...gone.keys()])]
        .filter((id) => !covered.has(id))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .map((id) => ({ id, amount: ((mine.get(id) ?? 0) + (refunded.get(id) ?? 0)) as Centavos }))
        .filter((p) => p.amount > 0),
      short: short as Centavos,
      spare: spare as Centavos,
      reverted: cappedSum([given as Centavos]),
      usd: usdOfPayments([...held.keys()].map((one) => byId.get(one))),
    };
  });
  return { hands, takenBack: (0 - takenBack) as Centavos };
}
