import type { CashMovement, Centavos, Order, Shift } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import type { LocalDb } from '../db/types';
import { addUsd, type HandInUsd, leftUsd, NO_USD } from './handInDollars';
import {
  isCrossReceipt,
  leftByClose,
  leftStands,
  receivedAfterClose,
  writtenOffAfterClose,
} from './handIn';

/**
 * #1487 (proposed, recommended default "siguiente-turno"): the cash a closed shift left with a
 * waiter (`ShiftClose.hand_ins_left`, what the closing tablet's corte listed: the device drops a
 * closed shift's orders, so it reads it from the close; the first close stands, so a recount
 * does not change it), less what later shifts received of it (`receivedAfterClose`). It shows on
 * the next open shift's Caja ("De un corte cerrado") and in her Mi turno until it is received.
 */
export interface LeftHandIn {
  /** The closed shift that left it. */
  shiftId: string;
  staffId: string;
  /** What she still has to hand over of it, above 0. */
  pending: Centavos;
}

/**
 * #1505: the cash movements the device holds, less those the server refused
 * (`cash_pending.refused`, `invalid` or `out_of_range`): it stored none of them, so a refused
 * receipt or write-off settles none of a closed corte's cash here either. The device keeps them
 * (never sent again as they are) for the refusal notice.
 */
export const STANDING_MOVEMENTS = `SELECT doc FROM pos_cash_movement
  WHERE id NOT IN (SELECT movement_id FROM cash_pending WHERE refused IS NOT NULL)`;

/** One waiter's left cash of one closed shift, received or not. */
interface LeftCash {
  shiftId: string;
  staffId: string;
  /** What she still has to hand over of it (0 or more). */
  pending: number;
  /** #1502: what a manager wrote off of it, at most what the receipts left (0 or more). */
  writtenOff: number;
}

/**
 * Each closed shift's left cash by waiter, oldest close first (then shift id): what the close
 * left, less what later shifts received (a receipt is real cash, so it counts first), less what
 * a manager wrote off (#1502, `writtenOffAfterClose`): the server's `left_owed` and corte.
 */
function leftCash(shifts: readonly Shift[], movements: readonly CashMovement[]): LeftCash[] {
  const closed = shifts
    .filter((s) => s.status === 'closed' && (s.close?.hand_ins_left ?? []).length > 0)
    .sort(
      (a, b) =>
        Date.parse(a.close?.at ?? '') - Date.parse(b.close?.at ?? '') ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  return closed.flatMap((s) => {
    const got = receivedAfterClose(s.id, movements);
    const off = writtenOffAfterClose(s.id, movements);
    // #1521: what the close left, read as the corte reads it now (`leftByClose`)
    return [...leftByClose(s, movements)].map(([staffId, owed]): LeftCash => {
      const left = Math.max(0, owed - (got.get(staffId) ?? 0));
      const writtenOff = Math.min(off.get(staffId) ?? 0, left);
      return { shiftId: s.id, staffId, pending: left - writtenOff, writtenOff };
    });
  });
}

/** Each closed shift's cash still with a waiter, oldest close first (then shift id). */
export function leftHandIns(
  shifts: readonly Shift[],
  movements: readonly CashMovement[],
): LeftHandIn[] {
  return leftCash(shifts, movements).flatMap((c): LeftHandIn[] =>
    c.pending > 0
      ? [{ shiftId: c.shiftId, staffId: c.staffId, pending: cappedSum([c.pending as Centavos]) }]
      : [],
  );
}

/**
 * #1502 (proposed, "dar-por-perdido"): what managers wrote off of the cash closed shifts the
 * device holds left with `staffId`: her Mi turno shows it as written off, not as owed.
 */
export function leftWrittenOff(
  shifts: readonly Shift[],
  movements: readonly CashMovement[],
  staffId: string,
): Centavos {
  return cappedSum(
    leftCash(shifts, movements)
      .filter((c) => c.staffId === staffId && c.writtenOff > 0)
      .map((c) => c.writtenOff as Centavos),
  );
}

/** One waiter's cash from closed cortes, as Caja lists it on the open shift. */
export interface DeskLeftHandIn {
  staffId: string;
  /** Her name, or null when this tablet does not know her. */
  name: string | null;
  /** All she still has to hand over of closed cortes: what "Recibir" receives. */
  pending: Centavos;
  /** The closed shifts it is from, oldest close first: one receipt each. */
  shiftIds: string[];
  /** TM-2105: the dollars in it (`leftUsd`), so Caja says what changes hands. */
  usd?: HandInUsd;
}

/**
 * #1496 (proposed, recommended default "marcar-y-corregir"): the receipts of a closed shift's
 * cash that another receipt of the same cash (same closed shift and waiter) also received, when
 * together they take more than the close left with her (`hand_ins_left`; nothing when the device
 * does not hold that shift). Two tablets that both received it before either synced: each keeps
 * its receipt in its drawer's count (the server stores both, flags the later `duplicate_hand_in`),
 * and Caja says so on the receipt, so the drawer without the cash corrects it. A receipt
 * corrected to nothing is no longer one of them, and the other then stands alone. The server's
 * `_received_twice` judges each receipt as it arrives; this looks at all of them at once.
 */
export function receivedTwice(
  shifts: readonly Shift[],
  movements: readonly CashMovement[],
): Set<string> {
  // #1527: a receipt or correction the server held counts for nothing (the server's
  // `left_received_of`)
  const fixes = new Map<string, number>();
  for (const m of movements) {
    if (m.kind === 'correction' && m.corrects_id != null && leftStands(m)) {
      fixes.set(m.corrects_id, (fixes.get(m.corrects_id) ?? 0) + m.amount);
    }
  }
  const byCash = new Map<string, { ids: string[]; total: number }>();
  for (const m of movements) {
    if (m.kind !== 'cash_in' || m.from_shift_id == null || m.from_staff_id == null) continue;
    if (isCrossReceipt(m)) continue; // #1511: an open shift's cash, judged by what it covers
    if (!leftStands(m)) continue;
    const net = m.amount + (fixes.get(m.id) ?? 0);
    if (net <= 0) continue;
    const key = `${m.from_shift_id} ${m.from_staff_id}`;
    const seen = byCash.get(key) ?? { ids: [], total: 0 };
    byCash.set(key, { ids: [...seen.ids, m.id], total: seen.total + net });
  }
  const twice = new Set<string>();
  for (const [key, { ids, total }] of byCash) {
    if (ids.length < 2) continue;
    const [shiftId = '', staffId = ''] = key.split(' ');
    const shift = shifts.find((s) => s.id === shiftId);
    // #1521: what the close left, read as the corte reads it now (`leftByClose`)
    const owed = shift == null ? 0 : (leftByClose(shift, movements).get(staffId) ?? 0);
    if (total > owed) for (const one of ids) twice.add(one);
  }
  return twice;
}

/**
 * What closed shifts of `locationId` left with each waiter and no later shift received yet, read
 * from the device's database (its closed shifts and every cash movement it holds but those the
 * server refused, `STANDING_MOVEMENTS`), by person in
 * the order of their oldest closed corte; and (#1496) the receipts another receipt of the same
 * cash also received (`receivedTwice`).
 */
export async function readLeftHandIns(
  db: LocalDb,
  locationId: string,
  /** TM-2105: the orders the device holds, to find the dollars a close left (`leftUsd`). */
  orders: readonly Order[] = [],
): Promise<{ rows: LeftHandIn[]; desk: DeskLeftHandIn[]; twice: Set<string> }> {
  const [shiftRows, moveRows] = await Promise.all([
    db.query(`SELECT doc FROM pos_shift WHERE status = 'closed'`),
    db.query(STANDING_MOVEMENTS),
  ]);
  const shifts = shiftRows
    .map((row) => JSON.parse(String(row.doc)) as Shift)
    .filter((s) => s.location_id === locationId);
  const moves = moveRows.map((row) => JSON.parse(String(row.doc)) as CashMovement);
  const rows = leftHandIns(shifts, moves);
  const twice = receivedTwice(shifts, moves);
  if (rows.length === 0) return { rows, desk: [], twice };
  const names = new Map(
    (await db.query(`SELECT id, name FROM staff`)).map((r) => [String(r.id), String(r.name)]),
  );
  const payments = new Map(orders.flatMap((o) => o.payments ?? []).map((p) => [p.id, p]));
  const byId = new Map(shifts.map((s) => [s.id, s]));
  const desk = new Map<string, DeskLeftHandIn>();
  for (const h of rows) {
    const seen = desk.get(h.staffId);
    const shift = byId.get(h.shiftId);
    const usd = addUsd(
      seen?.usd ?? NO_USD,
      shift === undefined ? NO_USD : leftUsd(shift, h.staffId, payments),
    );
    desk.set(h.staffId, {
      staffId: h.staffId,
      name: names.get(h.staffId) ?? null,
      pending: cappedSum([seen?.pending ?? (0 as Centavos), h.pending]),
      shiftIds: [...(seen?.shiftIds ?? []), h.shiftId],
      ...(usd.amount > 0 ? { usd } : {}),
    });
  }
  return { rows, desk: [...desk.values()], twice };
}
