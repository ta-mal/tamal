import type { CashMovement, Centavos, Shift } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import type { LocalDb } from '../db/types';
import { receivedAfterClose } from './handIn';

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

/** Each closed shift's cash still with a waiter, oldest close first (then shift id). */
export function leftHandIns(
  shifts: readonly Shift[],
  movements: readonly CashMovement[],
): LeftHandIn[] {
  const closed = shifts
    .filter((s) => s.status === 'closed' && (s.close?.hand_ins_left ?? []).length > 0)
    .sort(
      (a, b) =>
        Date.parse(a.close?.at ?? '') - Date.parse(b.close?.at ?? '') ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  return closed.flatMap((s) => {
    const got = receivedAfterClose(s.id, movements);
    return (s.close?.hand_ins_left ?? []).flatMap((h): LeftHandIn[] => {
      const pending = h.amount - (got.get(h.staff_id) ?? 0);
      return pending > 0
        ? [{ shiftId: s.id, staffId: h.staff_id, pending: cappedSum([pending as Centavos]) }]
        : [];
    });
  });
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
  const fixes = new Map<string, number>();
  for (const m of movements) {
    if (m.kind === 'correction' && m.corrects_id != null) {
      fixes.set(m.corrects_id, (fixes.get(m.corrects_id) ?? 0) + m.amount);
    }
  }
  const byCash = new Map<string, { ids: string[]; total: number }>();
  for (const m of movements) {
    if (m.kind !== 'cash_in' || m.from_shift_id == null || m.from_staff_id == null) continue;
    const net = m.amount + (fixes.get(m.id) ?? 0);
    if (net <= 0) continue;
    const key = `${m.from_shift_id} ${m.from_staff_id}`;
    const seen = byCash.get(key) ?? { ids: [], total: 0 };
    byCash.set(key, { ids: [...seen.ids, m.id], total: seen.total + net });
  }
  const twice = new Set<string>();
  for (const [key, { ids, total }] of byCash) {
    if (ids.length < 2) continue;
    const [shiftId, staffId] = key.split(' ');
    const left = shifts.find((s) => s.id === shiftId)?.close?.hand_ins_left ?? [];
    const owed = left.filter((h) => h.staff_id === staffId).reduce((sum, h) => sum + h.amount, 0);
    if (total > owed) for (const one of ids) twice.add(one);
  }
  return twice;
}

/**
 * What closed shifts of `locationId` left with each waiter and no later shift received yet, read
 * from the device's database (its closed shifts and every cash movement it holds), by person in
 * the order of their oldest closed corte; and (#1496) the receipts another receipt of the same
 * cash also received (`receivedTwice`).
 */
export async function readLeftHandIns(
  db: LocalDb,
  locationId: string,
): Promise<{ rows: LeftHandIn[]; desk: DeskLeftHandIn[]; twice: Set<string> }> {
  const [shiftRows, moveRows] = await Promise.all([
    db.query(`SELECT doc FROM pos_shift WHERE status = 'closed'`),
    db.query(`SELECT doc FROM pos_cash_movement`),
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
  const desk = new Map<string, DeskLeftHandIn>();
  for (const h of rows) {
    const seen = desk.get(h.staffId);
    desk.set(h.staffId, {
      staffId: h.staffId,
      name: names.get(h.staffId) ?? null,
      pending: cappedSum([seen?.pending ?? (0 as Centavos), h.pending]),
      shiftIds: [...(seen?.shiftIds ?? []), h.shiftId],
    });
  }
  return { rows, desk: [...desk.values()], twice };
}
