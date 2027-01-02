import type {
  CashMovement,
  Centavos,
  DenominationCount,
  Location,
  Order,
  Payment,
  PosStaff,
  Shift,
} from '@tamal/api-client';
import { cappedSum, MoneyError } from '@tamal/money';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { LocalDb, SqlStatement } from '../db/types';
import { type PosContextValue, usePosContext } from '../modules/pos/PosContext';
import {
  type PinKeys,
  proveCashMovementAuthorization,
  proveFloatCorrectionAuthorization,
  proveRecountAuthorization,
} from '../pin/pinCrypto';
import { closerOf, recountNeedsManager } from './recountPin';
import { recountBeforeKey, recountRefusedKey } from './cashOutbox';
import { type Actor, PosError } from './orderDocs';
import { readState, serially, writable } from './orderStore';
import {
  closeShift,
  correctFloat,
  correctMovement,
  type FloatFixInput,
  handInReceipts,
  type MovementInput,
  openShift,
  recordMovement,
  recountShift,
  tipPayouts,
} from './shiftDocs';
import { HAND_IN_REASON, WRITE_OFF_REASONS, type WriteOffReason } from '@tamal/tickets';
import { COVERS_MAX, type PendingHandIn } from './handIn';
import { type DeskLeftHandIn, readLeftHandIns } from './leftHandIns';
import { allStandingMovements, type OtherHandIn, otherHandInsOf } from './crossHandIns';
import { changeFixRows, fixable, standingFixOf } from './changeFix';
import {
  cashAfterClose,
  countedPayments,
  expectedCashOf,
  latestCounted,
  mayRecount,
  ordersTaken,
  revertedReceivedHere,
  shiftsById,
  tableCashOf,
} from './shiftRules';
import { keepOrders } from './corteKept';
import { businessToday } from './orderDocs';
import { onServerClock } from './serverClock';
import { owedByDrawer, paidThenReversed, waiterAt, waiterTipsOf } from './tipPayout';
import { correctionIsManagers } from './correctionNeeds';
import { redactCashMovement, redactShiftTexts } from './redactText';
import { localDb, useSyncState } from './store';
import { localWrites, notifyWrite } from './writes';

/**
 * The one way the tablet writes a cash shift: open with a float, record cash in and out, fix
 * a mistake with a correction, close with a count. Like orders (`orderStore.ts`), each command
 * saves the document and its place in the outbox (`shift_pending`, `cash_pending`) in ONE
 * transaction and never waits for the network. The expected cash is worked out on the device
 * from its own documents (money rule 14); the server recomputes it.
 *
 * Who may: opening and closing need `pos.shift`, a movement or a correction `pos.cash_movement`
 * (a person without it asks a manager to do it; a manager's PIN on the spot is #175's next step).
 * #1530: a correction of a closed corte's receipt needs `pos.reopen` too (`correctionIsManagers`).
 */

export interface CashDesk {
  /** This tablet's open shift. */
  shift: Shift;
  /** Oldest first; corrections are entries of their own. Refused ones too, marked (`refused`). */
  movements: CashMovement[];
  /**
   * #1513: the ids of `movements` the server refused (`cash_pending.refused`): it stored none of
   * them, so they count in no hand-in and not in `expected`; Caja says so on the row.
   */
  refused: ReadonlySet<string>;
  /**
   * Float + cash taken + movements. Never shown before the count (the blind close). Null when
   * the sum passes the money cap (#994): Caja says so and the close stays refused.
   */
  expected: Centavos | null;
  /**
   * #1449: the waiters' cash at the table not yet handed over, each with her name ("Por
   * entregar"; only those with something pending). Never in `expected`; "Recibir" moves it.
   */
  handIns: DeskHandIn[];
  /**
   * #1511 (proposed, "cualquier-turno"): what waiters still hold of the cash their tablets charged
   * into the location's other open shifts. Caja's "Recibir" takes it with hers of this shift, into
   * this drawer's count; never in `expected` before that, never a reason to wait at the close.
   */
  otherHandIns: OtherHandIn[];
  /**
   * #1576 (proposed, "propina-tuya"): the card tips each waiter is owed (only where waiters
   * collect). Caja shows them on her row before the tap; "Recibir" pays them from the drawer.
   */
  tipsOwed: DeskTipsOwed[];
  /**
   * #1576: of those, what was charged into this shift, in centavos: the close waits for it as it
   * waits for a waiter's cash (another register's tips never hold this drawer's close).
   */
  tipsOwedHere: Centavos;
  /**
   * #1592 (proposed, "pagada-sin-ganar"): the tips of the location's business today (or of this
   * shift) a payout paid whose payment was refunded since, by refund. Caja lists them for the
   * manager; never owed again, never a reason to wait at the close.
   */
  tipsReversed: DeskTipReversed[];
  /**
   * #1824 (proposed, "revertido-no-se-entrega"): per waiter, the cash this drawer received from
   * her of payments reversed since. It is in the drawer and out of `expected` (the drawer gives
   * it back); Caja says so, so it is never silently lost. Never a reason to wait at the close.
   */
  revertedHandIns: DeskRevertedHandIn[];
  /**
   * #1487: what closed cortes of the location left with each waiter and no later shift received
   * ("De un corte cerrado"). Never in `expected`, never a reason to wait at the close; its
   * "Recibir" needs `pos.reopen` (`receiveLeftHandIn`).
   */
  leftHandIns: DeskLeftHandIn[];
  /**
   * #1496: the ids of this drawer's receipts of a closed corte's cash that another drawer also
   * received (`receivedTwice`): Caja says so on the receipt, so the drawer without the cash
   * corrects it. Both stay in their drawer's `expected` until then.
   */
  receivedTwice: ReadonlySet<string>;
  /**
   * #1530: the ids of this drawer's receipts of a closed corte's cash (`correctionIsManagers`):
   * correcting one needs `pos.reopen` too, so Caja asks a manager's PIN before it saves.
   */
  managerFixes: ReadonlySet<string>;
  /** #1510: the people this tablet knows by id, so a receipt can say whose cash it was. */
  staffNames: ReadonlyMap<string, string>;
  /** #1810: this drawer's latest cash payments into it, newest first (at most 8). */
  cashSales: DeskCashSale[];
  /** #1810: the counted change corrections of this drawer, by time. */
  changeFixes: DeskChangeFix[];
  /**
   * #1770 ("caja-de-ayer"): the location's day rule (time zone and corte cutoff), so Caja tells a
   * drawer of an earlier business day; null before the tablet holds its location.
   */
  location?: Pick<Location, 'timezone' | 'business_day_cutoff'> | null;
}

/**
 * #1592 (proposed, "pagada-sin-ganar"): a tip a payout paid a waiter whose payment was refunded
 * or reversed since (`paidThenReversed`): she has it, no longer earned; the manager decides.
 */
export interface DeskTipReversed {
  paymentId: string;
  staffId: string;
  name: string | null;
  folio: string;
  tip: Centavos;
}

/** #1810: a cash payment of this drawer, offered by Caja's "Corregir cambio" (newest first). */
export interface DeskCashSale {
  orderId: string;
  folio: string;
  payment: Payment;
  /** The change its standing correction says was given, or null when it has none. */
  given: number | null;
}

/** #1810: a counted change correction of this drawer, listed in Caja as "Cambio corregido". */
export interface DeskChangeFix {
  eventId: string;
  orderId: string;
  folio: string;
  /** What it adds to the drawer (below 0: less). */
  difference: number;
  at: string;
}

/** The most sales Caja's "Corregir cambio" offers. */
const CASH_SALES_MAX = 8;

export interface DeskHandIn extends PendingHandIn {
  /** The waiter's name, or null when this tablet does not know her. */
  name: string | null;
}

/** #1824: what this drawer received from one waiter of payments reversed since. */
export interface DeskRevertedHandIn {
  staffId: string;
  /** The waiter's name, or null when this tablet does not know her. */
  name: string | null;
  amount: Centavos;
}

/**
 * #1576: one waiter's card tips the cashier pays her at "Recibir" (`tipsOwedOf`). #1632
 * (proposed, "como-tarjeta"): with the cash tips taken into a drawer on her tables.
 */
export interface DeskTipsOwed {
  staffId: string;
  name: string | null;
  /** `card` + `cash` + `transfer` + `other`. */
  amount: Centavos;
  /** #1632: of `amount`, her card tips. */
  card: Centavos;
  /** #1632: of `amount`, the cash tips taken into a drawer on her tables. */
  cash: Centavos;
  /** #1708 (proposed, "spei-caja"): of `amount`, her transfer tips. */
  transfer: Centavos;
  /** #1708: of `amount`, her voucher and "Otro" tips. */
  other: Centavos;
  /** The payments whose tips are owed, by id, with each tip: what the payout names. */
  owed: { id: string; tip: Centavos }[];
}

/**
 * A manager's PIN typed on the spot for a person without `pos.cash_movement` (#1028): who, and
 * the proof key the right PIN gave. The command makes its one proof and zeroes the key, whatever
 * happens; a person who may needs no manager, and the key is zeroed unused.
 */
export interface CashApproval {
  staffId: string;
  keys: PinKeys;
  /**
   * TM-2264 (recount only): the closer allows her own, as the only one here with a PIN who may
   * reopen. The PINs live in the tablet's vault, not in its database, so the sheet that knows
   * them says so; the server decides again from its own records (`needs_second_manager`).
   */
  alone?: boolean;
}

export interface ShiftCommands {
  open(openingFloat: number): Promise<Shift>;
  record(
    input: Omit<MovementInput, 'shiftId'> & { approval?: CashApproval },
  ): Promise<CashMovement>;
  /**
   * #1449 "Recibir": the cashier receives what a waiter still has to hand over, all of it as it
   * stands now: a `cash_in` that names her, which moves it into the drawer's count. Nothing
   * pending is refused (`nothing_to_receive`). #1511: with what her tablet charged into the
   * location's other open shifts (`otherHandIns`), one receipt per shift naming it. #1576
   * (proposed, "propina-tuya"): her cash is the sale cash alone (her cash tips are hers), and the
   * same tap pays her card tips from the drawer (`tipsOwed`, a `tip_payout`); a waiter owed
   * only card tips is paid them. Returns the first movement it wrote.
   */
  receiveHandIn(staffId: string): Promise<CashMovement>;
  /**
   * #1487 (proposed, "siguiente-turno"): receives into this tablet's open shift all that closed
   * cortes left with a waiter, one `cash_in` per closed shift naming it (`from_shift_id`). A
   * person who may not reopen needs a manager's PIN (`approval`), one proof per receipt.
   * Nothing pending is refused (`nothing_to_receive`).
   */
  receiveLeftHandIn(staffId: string, approval?: CashApproval): Promise<CashMovement[]>;
  /**
   * #1502 (proposed, "dar-por-perdido"): a manager writes off all that closed cortes left with a
   * waiter and nobody will hand over, with a reason (`WRITE_OFF_REASONS`): one `write_off` per
   * closed shift naming it, recorded in this tablet's open shift, in no drawer. The same rule as
   * "Recibir": a person who may not reopen needs a manager's PIN (`approval`). Nothing pending is
   * refused (`nothing_to_receive`).
   */
  writeOffLeftHandIn(
    staffId: string,
    reason: WriteOffReason,
    approval?: CashApproval,
  ): Promise<CashMovement[]>;
  correct(
    movementId: string,
    input: {
      rightAmount: number;
      reasonCode: string;
      note?: string | null;
      approval?: CashApproval;
    },
  ): Promise<CashMovement>;
  /**
   * TM-2258 ("fondo-corregir"): corrects this tablet's open shift's mistyped opening float, a
   * fact on the shift (`float_corrections`), never a cash movement. A person who may reopen
   * (`pos.reopen`) corrects alone; anyone else with a manager's PIN (`approval`), whose proof
   * signs this very correction. The key is zeroed whatever happens.
   */
  correctFloat(input: FloatFixInput & { approval?: CashApproval }): Promise<Shift>;
  /** Closes this tablet's shift with the counted drawer. The difference is saved, not shown here. */
  close(input: { counted: readonly DenominationCount[]; note: string | null }): Promise<Shift>;
  /**
   * Counts a closed shift of this tablet again, with why: the closer or a person who may reopen.
   * The server decides whether it stands (contract 03 section 5.1 rule 6). #175: the closer's
   * recount needs another manager's PIN (`approval`); the key is zeroed whatever happens.
   */
  recount(
    shiftId: string,
    input: { counted: readonly DenominationCount[]; reason: string; approval?: CashApproval },
  ): Promise<Shift>;
}

type Who = Pick<PosContextValue, 'staffId' | 'deviceId'>;

async function readLocation(db: LocalDb): Promise<Location> {
  const location = await readState<Location>(db, 'location');
  if (location === null) throw new PosError('device_not_ready', 'the device has no snapshot yet');
  return location;
}

async function can(db: LocalDb, staffId: string, permission: string): Promise<void> {
  const [row] = await db.query(`SELECT doc FROM staff WHERE id = ?`, [staffId]);
  const person = row === undefined ? null : (JSON.parse(String(row.doc)) as PosStaff);
  if (person === null || !person.is_active || !person.permissions.includes(permission as never)) {
    throw new PosError('permission_missing', `${permission} is needed`);
  }
}

/** TM-2264: the push code of a self-allowed recount the server refused (`PushRejection`). */
const SECOND_MANAGER = 'needs_second_manager';

/** This tablet's open shift of the location it is paired to; the latest when there are several. */
async function myShift(db: LocalDb, deviceId: string): Promise<Shift | null> {
  const rows = await db.query(
    `SELECT doc FROM pos_shift WHERE status = 'open'
        AND json_extract(doc, '$.device_id') = ?
        AND json_extract(doc, '$.location_id') = (SELECT value FROM local_state WHERE key = 'location_id')`,
    [deviceId],
  );
  const mine = rows.map((row) => JSON.parse(String(row.doc)) as Shift);
  mine.sort((a, b) => Date.parse(b.opened_at) - Date.parse(a.opened_at) || (a.id < b.id ? -1 : 1));
  return mine[0] ?? null;
}

/** The shift this tablet closed last, in the location it is paired to; null when none. */
export async function readLastClosedShift(db: LocalDb, deviceId: string): Promise<Shift | null> {
  const rows = await db.query(
    `SELECT doc FROM pos_shift WHERE status = 'closed'
        AND json_extract(doc, '$.device_id') = ?
        AND json_extract(doc, '$.location_id') = (SELECT value FROM local_state WHERE key = 'location_id')`,
    [deviceId],
  );
  const closed = rows.map((row) => JSON.parse(String(row.doc)) as Shift);
  const at = (s: Shift) => Date.parse(s.close?.at ?? s.updated_at);
  closed.sort((a, b) => at(b) - at(a) || (a.id < b.id ? -1 : 1));
  return closed[0] ?? null;
}

/**
 * Why a recount of this shift cannot go yet (#1019): its close is still going to the server
 * (`shift_unsent`), the server refused it (`shift_refused`), or the server says this tablet is not
 * paired to the shift's location (`shift_misplaced`, it keeps waiting for a pairing fix). Null:
 * the server holds it.
 *
 * TM-2264: `recount_refused_second` is a notice, not a block: the server refused the closer's own
 * recount (another manager with a PIN is here) and the tablet put the first count back
 * (`cashOutbox.settleCash`). Only her own PIN is refused again; another manager's still works.
 */
export async function readRecountBlock(
  db: LocalDb,
  shiftId: string,
): Promise<'shift_unsent' | 'shift_refused' | 'shift_misplaced' | 'recount_refused_second' | null> {
  const [row] = await db.query(`SELECT refused, misplaced FROM shift_pending WHERE shift_id = ?`, [
    shiftId,
  ]);
  if (row === undefined) {
    const [said] = await db.query(`SELECT 1 FROM local_state WHERE key = ?`, [
      recountRefusedKey(shiftId),
    ]);
    return said === undefined ? null : 'recount_refused_second';
  }
  // a refusal kept on the row (no shift was kept to put back): the server kept the first count
  if (String(row.refused ?? '').startsWith(`${SECOND_MANAGER}:`)) return 'recount_refused_second';
  if (row.refused != null) return 'shift_refused';
  return row.misplaced == null ? 'shift_unsent' : 'shift_misplaced';
}

/** Every movement of the shift the device holds, refused ones too (Caja lists them, marked). */
async function movementsOf(db: LocalDb, shiftId: string): Promise<CashMovement[]> {
  const rows = await db.query(`SELECT doc FROM pos_cash_movement WHERE shift_id = ?`, [shiftId]);
  return rows
    .map((row) => JSON.parse(String(row.doc)) as CashMovement)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1));
}

/** The ids of the movements the server refused (`cash_pending.refused`): it stored none. */
async function refusedMovementIds(db: LocalDb): Promise<Set<string>> {
  const rows = await db.query(`SELECT movement_id FROM cash_pending WHERE refused IS NOT NULL`);
  return new Set(rows.map((row) => String(row.movement_id)));
}

/**
 * #1513: the shift's movements the server did not refuse, as `STANDING_MOVEMENTS` (#1505). A
 * refused receipt settles nothing and is in no drawer: the hand-ins, the expected drawer,
 * "Recibir", a correction and the close count only these.
 */
async function standingOf(db: LocalDb, shiftId: string): Promise<CashMovement[]> {
  const refused = await refusedMovementIds(db);
  return (await movementsOf(db, shiftId)).filter((m) => !refused.has(m.id));
}

/** Every order the device holds that is not an open table: the sales and payments of the corte. */
export async function heldOrders(db: LocalDb): Promise<Order[]> {
  const rows = await db.query(`SELECT doc FROM pos_order`);
  return rows.map((row) => JSON.parse(String(row.doc)) as Order);
}

/** Every shift the device holds: its open ones and those its payments name. */
export async function heldShifts(db: LocalDb): Promise<Shift[]> {
  // A 'stale' row is a shift the server no longer has open, kept for its waiting movements: its
  // copy still reads as open, so it is not one the rules may place a sale or a payment in.
  const rows = await db.query(`SELECT doc FROM pos_shift WHERE status != 'stale'`);
  return rows.map((row) => JSON.parse(String(row.doc)) as Shift);
}

/** #1530: the shifts this tablet holds open (a 'stale' one is not), this tablet's own included. */
async function openShiftIds(db: LocalDb, shift: Shift): Promise<ReadonlySet<string>> {
  const open = (await heldShifts(db)).filter((s) => s.status === 'open').map((s) => s.id);
  return new Set([...open, shift.id]);
}

/**
 * What the shift's drawer should hold, as the server works it out (`shiftRules.expectedCashOf`):
 * the cash of the payments in its drawer, which includes cash taken after a closed shift's close.
 */
async function expectedOf(db: LocalDb, shift: Shift, movements: CashMovement[]): Promise<Centavos> {
  return (await sumOf(db, shift, movements)).expected;
}

/** The sum, and the newest instant of a payment in it: a close is stamped no earlier (#1028). */
async function sumOf(
  db: LocalDb,
  shift: Shift,
  movements: CashMovement[],
): Promise<{ expected: Centavos; latest: number }> {
  const known = shiftsById([...(await heldShifts(db)), shift]);
  const location = await readState<Location>(db, 'location');
  const weekdays = location?.closed_weekdays ?? [];
  const ours = (await heldOrders(db)).filter((o) => o.location_id === shift.location_id);
  const taken = ordersTaken(shift, ours, known, weekdays);
  // #1511: with other shifts' receipts that name this one and their corrections (`tableCash`
  // reads what they fell short of); only this shift's own movements move its drawer
  const all = await allStandingMovements(db);
  const ids = new Set(
    all.filter((m) => m.shift_id !== shift.id && m.from_shift_id === shift.id).map((m) => m.id),
  );
  const named = all.filter(
    (m) => ids.has(m.id) || (m.corrects_id != null && ids.has(m.corrects_id)),
  );
  return {
    // #1489: every order of the location, so a refund this drawer paid of another's cash counts
    expected: expectedCashOf(shift, ours, [...movements, ...named], known, weekdays),
    latest: latestCounted(shift, taken, known, weekdays),
  };
}

/**
 * The state of this tablet's drawer, or null when no shift is open on it. `nowMs`: the tablet's
 * clock, for the business day whose card tips are owed (#1576).
 */
export async function readCashDesk(
  db: LocalDb,
  deviceId: string,
  nowMs: number = Date.now(),
): Promise<CashDesk | null> {
  const shift = await myShift(db, deviceId);
  if (shift === null) return null;
  const movements = await movementsOf(db, shift.id);
  const allRefused = await refusedMovementIds(db);
  const refused = new Set(movements.filter((m) => allRefused.has(m.id)).map((m) => m.id));
  const standing = movements.filter((m) => !refused.has(m.id));
  const { handIns, revertedHandIns } = await handInsOf(db, shift);
  const left = await readLeftHandIns(db, shift.location_id);
  const leftHandIns = left.desk;
  const mine = new Set(movements.map((m) => m.id));
  const receivedTwice = new Set([...left.twice].filter((one) => mine.has(one)));
  const staffNames = await staffNamesOf(db);
  const otherHandIns = await otherHandInsOf(db, shift);
  const tipsOwed = await tipsOwedOf(db, shift, staffNames, nowMs);
  const tipsOwedHere = cappedSum(
    (await tipsOwedOf(db, shift, staffNames, nowMs, true)).map((t) => t.amount),
  );
  const open = await openShiftIds(db, shift);
  const managerFixes = new Set(
    standing.filter((m) => correctionIsManagers(m, open)).map((m) => m.id),
  );
  const desk = {
    shift,
    movements,
    refused,
    handIns,
    otherHandIns,
    tipsOwed,
    tipsOwedHere,
    tipsReversed: await tipsReversedOf(db, shift, staffNames, nowMs),
    revertedHandIns,
    leftHandIns,
    receivedTwice,
    managerFixes,
    staffNames,
    ...(await changeFixDeskOf(db, shift)),
    location: await readState<Location>(db, 'location'),
  };
  try {
    return { ...desk, expected: await expectedOf(db, shift, standing) };
  } catch (error) {
    // A sum past the money cap is not a number to show or to close with (#970): the screen says
    // so in words (#994) instead of staying blank.
    if (error instanceof MoneyError) {
      return { ...desk, expected: null };
    }
    throw error;
  }
}

/**
 * #1810 (proposed, "corregir-cambio"): the cash payments this drawer counts (newest first, at
 * most 8, none reversed or at the table) and its counted change corrections, from the orders this
 * tablet holds of the location.
 */
async function changeFixDeskOf(
  db: LocalDb,
  shift: Shift,
): Promise<{ cashSales: DeskCashSale[]; changeFixes: DeskChangeFix[] }> {
  const known = shiftsById([...(await heldShifts(db)), shift]);
  const weekdays = (await readState<Location>(db, 'location'))?.closed_weekdays ?? [];
  const ours = (await heldOrders(db)).filter((o) => o.location_id === shift.location_id);
  const taken = ordersTaken(shift, ours, known, weekdays);
  const sales = taken.flatMap((order) =>
    countedPayments(shift, [order], known, weekdays)
      .filter((p) => fixable(p))
      .map((payment) => ({
        orderId: order.id,
        folio: order.folio,
        payment,
        given: standingFixOf(order, payment.id)?.data.change_given ?? null,
      })),
  );
  const ids = new Set(sales.map((s) => s.payment.id));
  return {
    cashSales: [...sales]
      .sort(
        (a, b) =>
          Date.parse(b.payment.created_at) - Date.parse(a.payment.created_at) ||
          (a.payment.id < b.payment.id ? -1 : 1),
      )
      .slice(0, CASH_SALES_MAX),
    changeFixes: changeFixRows(ours, ids)
      .filter((row) => row.counted !== false)
      .map((row) => ({
        eventId: row.event_id,
        orderId: row.order_id,
        folio: row.folio,
        difference: row.difference,
        at: row.at,
      })),
  };
}

/**
 * #1449: what each waiter still has to hand over in this shift's money, by name. #1511: with
 * every standing movement the device holds, so what another open shift's drawer received of it
 * (`isCrossReceipt`) is hers no more. #1824: with what this drawer received of payments reversed
 * since, by waiter: of this shift's money (`PendingHandIn.reverted`) and of another open shift's
 * (`revertedReceivedHere`), as the corte's `HandIn.reverted` says it.
 */
async function handInsOf(
  db: LocalDb,
  shift: Shift,
): Promise<{ handIns: DeskHandIn[]; revertedHandIns: DeskRevertedHandIn[] }> {
  const known = shiftsById([...(await heldShifts(db)), shift]);
  const weekdays = (await readState<Location>(db, 'location'))?.closed_weekdays ?? [];
  const ours = (await heldOrders(db)).filter((o) => o.location_id === shift.location_id);
  const taken = ordersTaken(shift, ours, known, weekdays);
  const movements = await allStandingMovements(db);
  const hands = tableCashOf(shift, taken, movements, known, weekdays).hands;
  const owing = hands.filter((h) => h.pending > 0);
  const reverted = revertedReceivedHere(shift, ours, movements, known, weekdays);
  for (const h of hands) reverted.set(h.staffId, (reverted.get(h.staffId) ?? 0) + h.reverted);
  const back = [...reverted.entries()]
    .filter(([, amount]) => amount > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (owing.length === 0 && back.length === 0) return { handIns: [], revertedHandIns: [] };
  const names = await staffNamesOf(db);
  return {
    handIns: owing.map((h) => ({ ...h, name: names.get(h.staffId) ?? null })),
    revertedHandIns: back.map(([staffId, amount]) => ({
      staffId,
      name: names.get(staffId) ?? null,
      amount: cappedSum([amount as Centavos]),
    })),
  };
}

/**
 * #1592 (proposed, recommended default "pagada-sin-ganar"): the tips a payout paid a waiter whose
 * payment was refunded or reversed since (`paidThenReversed`), of the orders this tablet holds of
 * the location's business today, charged into this shift or refunded today, with every standing
 * payout it holds. Whatever `waiters_collect` says: a payout happened.
 */
async function tipsReversedOf(
  db: LocalDb,
  shift: Shift,
  names: ReadonlyMap<string, string>,
  nowMs: number,
): Promise<DeskTipReversed[]> {
  const location = await readState<Location>(db, 'location');
  const today =
    location == null ? null : businessToday(location, new Date(onServerClock(nowMs)).toISOString());
  const orders = (await heldOrders(db)).filter((o) => o.location_id === shift.location_id);
  // security review round 1: or refunded today, though paid on an earlier day by a drawer since
  // closed (that corte lists it as well)
  const refundedToday = (at: string) =>
    location != null && today !== null && businessToday(location, at) === today;
  const refunded = orders.flatMap((o) =>
    (o.payments ?? []).filter(
      (p) =>
        p.reversal != null &&
        ((today !== null && o.business_date === today) ||
          p.shift_id === shift.id ||
          refundedToday(p.reversal.at)),
    ),
  );
  if (refunded.length === 0) return [];
  return paidThenReversed(refunded, orders, await allStandingMovements(db)).map((r) => ({
    paymentId: r.payment_id,
    staffId: r.staff_id,
    name: names.get(r.staff_id) ?? null,
    folio: r.folio,
    tip: r.tip,
  }));
}

/**
 * #1576 (proposed, recommended default "propina-tuya"): the card tips the cashier pays each waiter
 * at her "Recibir" (#1632, proposed, "como-tarjeta": and the cash tips taken into a drawer on her
 * tables, `owedByDrawer`; #1708, "spei-caja": and her transfer, voucher and "Otro" tips), from
 * the orders this tablet holds of the location's business today
 * (`waiterTipsOf`, as her Mi turno counts them), less what a payout already paid. Only where the
 * location's waiters collect at the table: elsewhere nothing changes. `nowMs` is the tablet's
 * clock, put on the server's (#1513) for the business day. `ownOnly` (the close's check, skeptic
 * review round 2): only tips charged into this shift, so another register's tips never hold this
 * drawer's close, as `handInsOf` reads only this shift's cash.
 */
async function tipsOwedOf(
  db: LocalDb,
  shift: Shift,
  names: ReadonlyMap<string, string>,
  nowMs: number,
  ownOnly = false,
): Promise<DeskTipsOwed[]> {
  const location = await readState<Location>(db, 'location');
  if (location?.waiters_collect !== true) return [];
  const orders = (await heldOrders(db)).filter((o) => o.location_id === shift.location_id);
  const movements = await allStandingMovements(db);
  const today = ownOnly
    ? null
    : businessToday(location, new Date(onServerClock(nowMs)).toISOString());
  // skeptic review: and those charged into this drawer's own shift whatever the day, so a shift
  // left open past the day's end still pays its evening's tips; never another register's open
  // shift of days ago (its own cashier pays those)
  const openShifts = new Set([shift.id]);
  const people = new Set<string>();
  for (const o of orders) {
    for (const p of o.payments ?? []) {
      // #1632: and the cash tips taken into a drawer on a waiter's table (`owedByDrawer`)
      if (p.reversal == null && owedByDrawer(p, o)) {
        // #1602: nobody's (null) for a hand-over to an id not in its canonical spelling
        const who = waiterAt(o, Date.parse(p.created_at));
        if (who !== null) people.add(who);
      }
    }
  }
  return [...people]
    .sort()
    .map((staffId) => {
      const tips = waiterTipsOf({
        orders,
        movements,
        staffId,
        locationId: shift.location_id,
        today,
        openShifts,
      });
      return {
        staffId,
        name: names.get(staffId) ?? null,
        amount: cappedSum([
          tips.cardOwedTotal,
          tips.drawerCashOwedTotal,
          tips.transferOwedTotal,
          tips.otherOwedTotal,
        ]),
        card: tips.cardOwedTotal,
        cash: tips.drawerCashOwedTotal,
        transfer: tips.transferOwedTotal,
        other: tips.otherOwedTotal,
        owed: [...tips.cardOwed, ...tips.drawerCashOwed, ...tips.transferOwed, ...tips.otherOwed],
      };
    })
    .filter((t) => t.amount > 0);
}

/** The names of the people this tablet knows, by staff id. */
export async function staffNamesOf(db: LocalDb): Promise<ReadonlyMap<string, string>> {
  return new Map(
    (await db.query(`SELECT id, name FROM staff`)).map((r) => [String(r.id), String(r.name)]),
  );
}

function saveShift(shift: Shift, nowMs: number): SqlStatement[] {
  return [
    {
      sql: `INSERT OR REPLACE INTO pos_shift (id, status, doc) VALUES (?, ?, ?)`,
      params: [shift.id, shift.status, JSON.stringify(redactShiftTexts(shift))], // #912
    },
    {
      sql: `INSERT INTO shift_pending (shift_id, rev, queued_at) VALUES (?, 1, ?)
            ON CONFLICT (shift_id) DO UPDATE SET rev = rev + 1, refused = NULL, misplaced = NULL`,
      params: [shift.id, nowMs],
    },
  ];
}

function saveMovement(movement: CashMovement, nowMs: number): SqlStatement[] {
  return [
    {
      sql: `INSERT INTO pos_cash_movement (id, shift_id, doc) VALUES (?, ?, ?)`,
      params: [movement.id, movement.shift_id, JSON.stringify(redactCashMovement(movement))], // #912
    },
    {
      sql: `INSERT INTO cash_pending (movement_id, queued_at) VALUES (?, ?)`,
      params: [movement.id, nowMs],
    },
  ];
}

export function createShiftCommands(
  database: () => Promise<LocalDb>,
  who: Who,
  clock: () => number = Date.now,
): ShiftCommands {
  const actorAt = (now: number): Actor => ({ by: who.staffId, deviceId: who.deviceId, now });

  /**
   * With `approval`, a person who lacks some of `permissions` is allowed by that manager, who must
   * hold every one she lacks (the server's rule: the maker or the authorizer holds each). One PIN
   * covers them all, so nobody is asked twice. Null: she holds them all and needs no manager.
   */
  async function allowedFor(
    db: LocalDb,
    permissions: readonly string[],
    approval: CashApproval | undefined,
  ): Promise<CashApproval | null> {
    const lacking: string[] = [];
    let refusal: unknown = null;
    for (const permission of permissions) {
      try {
        await can(db, who.staffId, permission);
      } catch (refused) {
        lacking.push(permission);
        refusal ??= refused;
      }
    }
    if (lacking.length === 0) return null;
    if (approval === undefined) throw refusal;
    // The sheet offers only the right people, but the PIN's owner is checked here too: the
    // server flags `permission_missing` for a proof by someone who may not allow it.
    await can(db, who.staffId, 'pos.shift'); // the asker is active staff of this tablet
    for (const permission of lacking) {
      try {
        await can(db, approval.staffId, permission);
      } catch {
        throw new PosError('approver_not_allowed', 'that person may not allow this');
      }
    }
    return approval;
  }

  /**
   * A command on this tablet's open shift. With `approval`, a person who lacks the permission is
   * allowed by that manager (who must hold it): `work` then gets the approval to sign with. #1530:
   * `needs` may be worked out from the open shift (what a correction needs depends on its target).
   */
  function onOpenShift<T>(
    needs: string | ((db: LocalDb, shift: Shift) => Promise<readonly string[]>),
    work: (db: LocalDb, shift: Shift, actor: Actor, approval: CashApproval | null) => Promise<T>,
    approval?: CashApproval,
  ): Promise<T> {
    return serially(async () => {
      try {
        const db = await writable(database);
        // a fixed permission is checked before the shift is read, as it always was
        let allowedBy = typeof needs === 'string' ? await allowedFor(db, [needs], approval) : null;
        const shift = await myShift(db, who.deviceId);
        if (shift === null)
          throw new PosError('no_open_shift', 'no cash shift is open on this tablet');
        if (typeof needs !== 'string')
          allowedBy = await allowedFor(db, await needs(db, shift), approval);
        return await work(db, shift, actorAt(clock()), allowedBy);
      } finally {
        // A proof key is for one proof: whatever happened, it ends here.
        approval?.keys.proofKey.fill(0);
      }
    });
  }

  /**
   * #1530: a correction needs `pos.cash_movement`, and `pos.reopen` too when its target is a
   * closed corte's receipt (`correctionIsManagers`), so the PIN is asked before, never held after.
   */
  async function correctionNeeds(
    db: LocalDb,
    shift: Shift,
    movementId: string,
  ): Promise<readonly string[]> {
    const target = (await standingOf(db, shift.id)).find((m) => m.id === movementId);
    if (target === undefined) return ['pos.cash_movement']; // `correct` says it is not here
    return correctionIsManagers(target, await openShiftIds(db, shift))
      ? ['pos.cash_movement', 'pos.reopen']
      : ['pos.cash_movement'];
  }

  /** The movement with the manager's name and proof on it, made once it is known to be valid. */
  async function approved(
    movement: CashMovement,
    approval: CashApproval | null,
    actor: Actor,
  ): Promise<CashMovement> {
    if (approval === null) return movement;
    const proof = await proveCashMovementAuthorization(
      approval.keys,
      approval.staffId,
      actor.deviceId,
      movement.id,
      actor.now,
      {
        kind: movement.kind,
        amount: movement.amount,
        shiftId: movement.shift_id,
        createdBy: movement.created_by,
        reasonCode: movement.reason_code,
        correctsId: movement.corrects_id ?? null,
        expenseCategoryId: movement.expense_category_id ?? null,
        note: movement.note ?? null,
        fromStaffId: movement.from_staff_id ?? null,
        fromShiftId: movement.from_shift_id ?? null,
      },
    );
    return { ...movement, authorized_by: approval.staffId, authorization_proof: proof };
  }

  /**
   * #1487 "Recibir" (`cash_in`) and #1502 "Dar por perdido" (`write_off`) of what closed cortes
   * left with a waiter: one movement per closed shift naming it, in this tablet's open shift, by
   * a person who may reopen or with a manager's PIN, one proof per movement.
   */
  function settleLeftHandIn(
    staffId: string,
    kind: 'cash_in' | 'write_off',
    reasonCode: string,
    approval: CashApproval | undefined,
  ): Promise<CashMovement[]> {
    return onOpenShift(
      'pos.reopen',
      async (db, shift, actor, allowedBy) => {
        // it is a cash movement too: the person or the manager may record one
        try {
          await can(db, who.staffId, 'pos.cash_movement');
        } catch (refused) {
          if (allowedBy === null) throw refused;
          try {
            await can(db, allowedBy.staffId, 'pos.cash_movement');
          } catch {
            throw new PosError('approver_not_allowed', 'that person may not allow this');
          }
        }
        // worked out here, in the same serial step as the save, so two taps settle it once
        const waiting = (await readLeftHandIns(db, shift.location_id)).rows.filter(
          (h) => h.staffId === staffId,
        );
        if (waiting.length === 0) {
          throw new PosError('nothing_to_receive', `nothing is waiting from ${staffId}`);
        }
        const moves: CashMovement[] = [];
        for (const h of waiting) {
          const valid = recordMovement(
            {
              shiftId: shift.id,
              kind,
              amount: h.pending,
              reasonCode,
              fromStaffId: staffId,
              fromShiftId: h.shiftId,
            },
            actor,
          );
          // one PIN typed, one proof per movement: each signs with its own copy of the key,
          // and `onOpenShift` zeroes the typed one at the end
          const copy =
            allowedBy === null
              ? null
              : {
                  staffId: allowedBy.staffId,
                  keys: { proofKey: allowedBy.keys.proofKey.slice() },
                };
          moves.push(await approved(valid, copy, actor));
        }
        await db.batch(moves.flatMap((m) => saveMovement(m, actor.now)));
        notifyWrite();
        return moves;
      },
      approval,
    );
  }

  /**
   * #175 (proposed, "recontar-pin"): the closer saw "Debía haber" and the difference, so their
   * recount carries another manager's PIN (`approval`, someone else who may reopen) and its proof
   * of this very recount; without it nothing is saved (the server would hold it). A manager
   * counting another person's shift needs none. The caller zeroes the key.
   */
  async function recountWith(
    shiftId: string,
    input: { counted: readonly DenominationCount[]; reason: string },
    approval: CashApproval | undefined,
  ): Promise<Shift> {
    const db = await writable(database);
    const [row] = await db.query(`SELECT doc FROM pos_shift WHERE id = ?`, [shiftId]);
    const shift = row === undefined ? null : (JSON.parse(String(row.doc)) as Shift);
    const here = await readState<Location>(db, 'location');
    if (shift?.device_id !== who.deviceId || shift.location_id !== here?.id) {
      throw new PosError('not_found', `shift ${shiftId} is not a closed shift of this tablet`);
    }
    const [person] = await db.query(`SELECT doc FROM staff WHERE id = ?`, [who.staffId]);
    const staff = person === undefined ? null : (JSON.parse(String(person.doc)) as PosStaff);
    // A shift with no close is refused by `recountShift` in its own words.
    const may =
      staff !== null &&
      staff.is_active &&
      (shift.close == null || mayRecount(shift, staff.id, staff.permissions));
    // After another person's recount replaced `close` here, the tablet no longer knows who
    // closed the shift: a person who could close says what happened, not "no permission" (#1019).
    const countedByOther = shift.close?.recount_reason != null && shift.close.by !== staff?.id;
    if (
      !may &&
      staff?.is_active === true &&
      countedByOther &&
      staff.permissions.includes('pos.shift')
    ) {
      throw new PosError('recount_by_other', 'another person counted this drawer again already');
    }
    if (!may) {
      throw new PosError('permission_missing', 'only the closer or a manager counts again');
    }
    // #175: the closer's recount needs someone else who may reopen; asked before anything else
    const closer = closerOf(shift);
    const approver = closer !== null && recountNeedsManager(staff.id, closer) ? approval : null;
    if (approver === undefined) {
      throw new PosError('recount_needs_manager', "the closer's recount needs a manager's PIN");
    }
    if (approver !== null) {
      try {
        await can(db, approver.staffId, 'pos.reopen');
      } catch {
        throw new PosError('approver_not_allowed', 'that person may not allow this');
      }
      // TM-2264 (proposed, "recuento-marcado"): the closer (who may reopen: checked above) allows
      // her own only as the only one here with a PIN who may, as the sheet that knows the PINs
      // says (`recountAlone`); the server checks that again from its own records
      if (approver.staffId === closer && approver.alone !== true) {
        throw new PosError('approver_not_allowed', 'the closer does not allow their own recount');
      }
    }
    const now = clock();
    // The cash taken into its drawer after the close that stands is in the sum, as the
    // server's is (#1028); the tablet drops a closed shift's own orders, so it adds what it holds
    const known = shiftsById([...(await heldShifts(db)), shift]);
    const weekdays = here.closed_weekdays ?? [];
    const ours = (await heldOrders(db)).filter((o) => o.location_id === shift.location_id);
    const late = cashAfterClose(shift, ordersTaken(shift, ours, known, weekdays), known, weekdays);
    let counted: Shift;
    try {
      counted = recountShift(
        shift,
        { ...input, lateCash: late.cash, lateUntil: late.until },
        actorAt(now),
      );
    } catch (error) {
      // #1085: these refusals say "a manager must review"; a person who may reopen is that
      // manager, so they get the code whose text says what to do themselves.
      if (
        error instanceof PosError &&
        staff.permissions.includes('pos.reopen') &&
        (error.code === 'shift_held' ||
          error.code === 'shift_resolved' ||
          error.code === 'recount_by_other')
      ) {
        throw new PosError(`${error.code}_manager`, error.message);
      }
      throw error;
    }
    // The server must hold the close this one follows first: a recount that reached it alone
    // would be its first close and hide the count before it (contract 5.1 rule 6).
    const blocked = await readRecountBlock(db, shiftId);
    // #1105: these two texts also say "ask a manager"; a person who may reopen gets their own.
    const suffix = staff.permissions.includes('pos.reopen') ? '_manager' : '';
    if (blocked === 'recount_refused_second') {
      // TM-2264: after the first count was put back only her own PIN is refused again; a refusal
      // still on its row (nothing was put back) is never sent again, like `shift_refused`
      const [waiting] = await db.query(`SELECT 1 FROM shift_pending WHERE shift_id = ?`, [shiftId]);
      if (waiting !== undefined || approver?.staffId === closer) {
        throw new PosError(blocked, 'the server found another manager who must allow the recount');
      }
    }
    if (blocked === 'shift_refused') {
      // A refused row is never sent again: waiting would not help.
      throw new PosError(`shift_refused${suffix}`, 'the server refused this shift');
    }
    if (blocked === 'shift_misplaced') {
      throw new PosError(
        `shift_misplaced${suffix}`,
        'the server says this tablet is not paired here',
      );
    }
    if (blocked !== null && blocked !== 'recount_refused_second') {
      throw new PosError('shift_unsent', 'the shift has not reached the server yet');
    }
    const close = counted.close;
    if (approver !== null && close != null) {
      // the proof signs the recount as saved: its instant, person, count and reason
      const proof = await proveRecountAuthorization(
        approver.keys,
        approver.staffId,
        who.deviceId,
        counted.id,
        Date.parse(close.at),
        { by: close.by, countedCash: close.counted_cash, reason: close.recount_reason ?? '' },
      );
      counted = {
        ...counted,
        close: { ...close, authorized_by: approver.staffId, authorization_proof: proof },
      };
    }
    await db.batch([
      // TM-2264: the shift as the server holds it (the recount waits on a confirmed close), put
      // back if the server refuses the recount before storing it (`cashOutbox.settleCash`)
      {
        sql: `INSERT OR REPLACE INTO local_state (key, value) VALUES (?, ?)`,
        params: [recountBeforeKey(shiftId), String(row?.doc)],
      },
      // a new recount goes: what the server said of the one before no longer applies
      { sql: `DELETE FROM local_state WHERE key = ?`, params: [recountRefusedKey(shiftId)] },
      ...saveShift(counted, now),
    ]);
    notifyWrite();
    return counted;
  }

  return {
    open: (openingFloat) =>
      serially(async () => {
        const db = await writable(database);
        await can(db, who.staffId, 'pos.shift');
        if ((await myShift(db, who.deviceId)) !== null) {
          throw new PosError('shift_already_open', 'this tablet already has an open shift');
        }
        const now = clock();
        const shift = openShift({ location: await readLocation(db), openingFloat }, actorAt(now));
        await db.batch(saveShift(shift, now));
        notifyWrite();
        return shift;
      }),

    record: ({ approval, ...input }) =>
      onOpenShift(
        'pos.cash_movement',
        async (db, shift, actor, allowedBy) => {
          // #1502 review: a write-off is a manager's (`pos.reopen`), made only through
          // `writeOffLeftHandIn`, never with this command's `pos.cash_movement` alone
          if (input.kind === 'write_off') {
            throw new PosError('invalid', 'a write-off is made with writeOffLeftHandIn');
          }
          // Validated first: no proof is made for a movement that will be refused
          const valid = recordMovement({ ...input, shiftId: shift.id }, actor);
          const movement = await approved(valid, allowedBy, actor);
          await db.batch(saveMovement(movement, actor.now));
          notifyWrite();
          return movement;
        },
        approval,
      ),

    receiveHandIn: (staffId) =>
      onOpenShift('pos.cash_movement', async (db, shift, actor) => {
        // worked out here, in the same serial step as the save, so two taps receive it once
        const waiting = (await handInsOf(db, shift)).handIns.find((h) => h.staffId === staffId);
        // #1511: and what her tablet charged into other open shifts, one receipt per shift
        const elsewhere = (await otherHandInsOf(db, shift)).filter(
          (o) => o.hand.staffId === staffId,
        );
        // #1475: the receipt names the payments it covers (several past COVERS_MAX)
        // #1576 (proposed, "propina-tuya"): and her card tips, paid from this drawer in the same
        // step (one tap), each tip named once: a payout of a tip already paid is not made again
        const tips = (await tipsOwedOf(db, shift, new Map(), actor.now)).find(
          (t) => t.staffId === staffId,
        );
        const receipts = [
          ...(waiting === undefined ? [] : handInReceipts(shift.id, waiting, actor)),
          ...elsewhere.flatMap((o) => handInReceipts(shift.id, o.hand, actor, o.shiftId)),
          ...(tips === undefined ? [] : tipPayouts(shift.id, staffId, tips.owed, actor)),
        ];
        const [first] = receipts;
        if (first === undefined) {
          throw new PosError('nothing_to_receive', `nothing is waiting from ${staffId}`);
        }
        await db.batch(receipts.flatMap((m) => saveMovement(m, actor.now)));
        notifyWrite();
        return first;
      }),

    receiveLeftHandIn: (staffId, approval) =>
      settleLeftHandIn(staffId, 'cash_in', HAND_IN_REASON, approval),

    writeOffLeftHandIn: (staffId, reason, approval) => {
      if (!(WRITE_OFF_REASONS as readonly string[]).includes(reason)) {
        return Promise.reject(new PosError('reason_required', 'a write-off needs its reason'));
      }
      return settleLeftHandIn(staffId, 'write_off', reason, approval);
    },

    correct: (movementId, { approval, ...input }) =>
      onOpenShift(
        (db, shift) => correctionNeeds(db, shift, movementId),
        async (db, shift, actor, allowedBy) => {
          // a refused movement is in no drawer: nothing to correct (Caja offers no "Corregir")
          const all = await standingOf(db, shift.id);
          const original = all.find((m) => m.id === movementId);
          if (original === undefined) {
            throw new PosError('not_found', `movement ${movementId} is not on this shift`);
          }
          const fix = await approved(
            correctMovement(original, all, input, actor),
            allowedBy,
            actor,
          );
          await db.batch(saveMovement(fix, actor.now));
          notifyWrite();
          return fix;
        },
        approval,
      ),

    recount: (shiftId, { approval, ...input }) =>
      serially(async () => {
        try {
          return await recountWith(shiftId, input, approval);
        } finally {
          // A proof key is for one proof: whatever happened, it ends here.
          approval?.keys.proofKey.fill(0);
        }
      }),

    correctFloat: ({ approval, ...input }) =>
      onOpenShift(
        'pos.reopen',
        async (db, shift, actor, allowedBy) => {
          // Validated first: no proof is made for a correction that will be refused
          let fixed = correctFloat(shift, input, actor);
          const all = fixed.float_corrections ?? [];
          const made = all[all.length - 1];
          if (allowedBy !== null && made !== undefined) {
            // the proof signs the correction as made: its instant, id, person, amount and the
            // reason as typed (before #912's masking, which `saveShift` does)
            const proof = await proveFloatCorrectionAuthorization(
              allowedBy.keys,
              allowedBy.staffId,
              actor.deviceId,
              fixed.id,
              Date.parse(made.at),
              {
                correctionId: made.id,
                by: made.by,
                openingFloat: made.opening_float,
                reason: made.reason,
              },
            );
            const signed = {
              ...made,
              authorized_by: allowedBy.staffId,
              authorization_proof: proof,
            };
            fixed = { ...fixed, float_corrections: [...all.slice(0, -1), signed] };
          }
          await db.batch(saveShift(fixed, actor.now));
          notifyWrite();
          return fixed;
        },
        approval,
      ),

    close: (input) =>
      onOpenShift('pos.shift', async (db, shift, actor) => {
        const movements = await standingOf(db, shift.id);
        const { expected, latest } = await sumOf(db, shift, movements);
        // #1474 (proposed, recommended default): cash a waiter still holds is received before the
        // close (Caja and the close sheet offer "Recibir"); a close that leaves some is a
        // manager's, and it names what it leaves so her Mi turno keeps showing it. The server
        // holds a close that leaves some by anyone else `permission_missing`. #1487: the next open
        // shift receives what it leaves (`receiveLeftHandIn`, with a manager).
        const left = (await handInsOf(db, shift)).handIns;
        // #1576 (proposed, skeptic review): and a waiter's card tips "Recibir" has not paid yet:
        // her card tips count her business day, so a close that leaves them may lose them
        const unpaid = await tipsOwedOf(db, shift, new Map(), actor.now, true);
        if (left.length > 0 || unpaid.length > 0) {
          try {
            await can(db, actor.by, 'pos.reopen');
          } catch {
            throw new PosError(
              'hand_ins_pending',
              left.length > 0
                ? 'a waiter still holds cash: receive it first'
                : 'a waiter is still owed her tips: pay them first',
            );
          }
        }
        // #1521: with her payments and their worth, so a receipt elsewhere this tablet has not
        // pulled yet is read as the corte would (`leftByClose`); none next to a receipt from
        // before v0.93.0 or past `COVERS_MAX` (the server's `left_cash.hand_in_left`)
        const handInsLeft = left.map((h) => ({
          staff_id: h.staffId,
          amount: h.pending,
          ...(h.legacy || h.openPayments.length > COVERS_MAX
            ? {}
            : {
                payments: h.openPayments.map((x) => ({ payment_id: x.id, amount: x.amount })),
                short: h.short,
                spare: h.spare,
              }),
        }));
        const closed = closeShift(
          shift,
          { ...input, expected, notBefore: latest, handInsLeft },
          actor,
        );
        // #1427: the orders the cashier counted against, kept with the close: a pull drops the
        // shift's closed orders, and the corte read after it must still list them.
        await db.batch([...saveShift(closed, actor.now), await keepOrders(db, closed)]);
        notifyWrite();
        return closed;
      }),
  };
}

// Hooks ----------------------------------------------------------------------------------------

/** The commands for the person at the screen; null where there is no paired tablet. */
export function useShiftCommands(): ShiftCommands | null {
  const context = usePosContext();
  return useMemo(
    () => (context === null ? null : createShiftCommands(localDb, context)),
    [context],
  );
}

/** This tablet's drawer, read again when a sync or a write changed the local data. */
export function useCashDesk(): { desk: CashDesk | null; ready: boolean } {
  const context = usePosContext();
  const { changes } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const [state, setState] = useState<{ desk: CashDesk | null; ready: boolean }>({
    desk: null,
    ready: false,
  });
  const deviceId = context?.deviceId ?? null;
  useEffect(() => {
    if (deviceId === null) return;
    let stopped = false;
    void localDb()
      .then((db) => readCashDesk(db, deviceId))
      .then((desk) => {
        if (!stopped) setState({ desk, ready: true });
      });
    return () => {
      stopped = true;
    };
  }, [deviceId, changes, writes]);
  return state;
}
