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
 * What closed shifts of `locationId` left with each waiter and no later shift received yet, read
 * from the device's database (its closed shifts and every cash movement it holds), by person in
 * the order of their oldest closed corte.
 */
// TODO: #1496 two tablets that both receive it before either syncs count it in both drawers
export async function readLeftHandIns(
  db: LocalDb,
  locationId: string,
): Promise<{ rows: LeftHandIn[]; desk: DeskLeftHandIn[] }> {
  const [shifts, moves] = await Promise.all([
    db.query(`SELECT doc FROM pos_shift WHERE status = 'closed'`),
    db.query(`SELECT doc FROM pos_cash_movement`),
  ]);
  const rows = leftHandIns(
    shifts
      .map((row) => JSON.parse(String(row.doc)) as Shift)
      .filter((s) => s.location_id === locationId),
    moves.map((row) => JSON.parse(String(row.doc)) as CashMovement),
  );
  if (rows.length === 0) return { rows, desk: [] };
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
  return { rows, desk: [...desk.values()] };
}
