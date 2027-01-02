import type { Shift } from '@tamal/api-client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { LocalDb } from '../db/types';
import { staffNamesOf } from './shiftStore';
import { localDb, useSyncState } from './store';
import { localWrites } from './writes';

/**
 * TM-2340 (proposed, recommended default, blind loop r174): "Cambiar forma de pago" is decided
 * before the method chips. The rule is #1829's, unchanged: a payment is changed only from the
 * drawer that took it (its shift open on the tablet that pays into it). Where it is not, the
 * sheet says which caja took it, or that its shift closed, and offers "Reabrir cuenta".
 */

/** The shift a payment was taken in, as this tablet holds it. */
export interface TakenShift {
  /** The shift is open on the server (the snapshot lists every open shift of the location). */
  open: boolean;
  /** The cashier who opened it, by the name staff see: "la caja de Beto". Null when unknown. */
  openedBy: string | null;
}

/** Why the sheet offers no method chips, or nothing when this tablet is the drawer. */
export type DrawerBlock =
  | { kind: 'no_open_shift' }
  | { kind: 'open_elsewhere'; cashier: string | null }
  | { kind: 'closed' };

/**
 * Where a change of method stops, or null when it goes on here (or is not known yet: a tablet
 * shows nothing to pick until `deciding` is false). `payDrawer` is the shift this tablet pays
 * into now (null: none open, undefined: still reading); `taken` the shift the payment names
 * (null: this tablet does not hold it open, undefined: still reading).
 */
export function drawerBlockOf(
  payDrawer: string | null | undefined,
  paymentShiftId: string,
  taken: TakenShift | null | undefined,
): DrawerBlock | null {
  if (payDrawer === undefined || payDrawer === paymentShiftId) return null;
  if (payDrawer === null) return { kind: 'no_open_shift' };
  if (taken === undefined) return null;
  if (!taken?.open) return { kind: 'closed' };
  return { kind: 'open_elsewhere', cashier: taken.openedBy };
}

/** Whether the sheet still cannot tell if this tablet is the payment's drawer. */
export function drawerDeciding(
  payDrawer: string | null | undefined,
  paymentShiftId: string,
  taken: TakenShift | null | undefined,
): boolean {
  if (payDrawer === undefined) return true;
  return payDrawer !== null && payDrawer !== paymentShiftId && taken === undefined;
}

/** The shift `shiftId` as this tablet holds it: null when it is not held (closed or unknown). */
export async function readTakenShift(db: LocalDb, shiftId: string): Promise<TakenShift | null> {
  // the row's own `status`: a snapshot marks a shift it no longer lists 'stale' and leaves the
  // status in its doc as it was (apply.ts), so the doc alone would still read open
  const rows = await db.query(`SELECT status, doc FROM pos_shift WHERE id = ?`, [shiftId]);
  const row = rows[0];
  if (row === undefined) return null;
  const shift = JSON.parse(String(row.doc)) as Shift;
  const names = await staffNamesOf(db);
  return { open: row.status === 'open', openedBy: names.get(shift.opened_by) ?? null };
}

/** `readTakenShift`, read again on each sync and write; undefined while reading. */
export function useTakenShift(shiftId: string): TakenShift | null | undefined {
  const { changes } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const [taken, setTaken] = useState<TakenShift | null | undefined>(undefined);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then((db) => readTakenShift(db, shiftId))
      .then(
        (found) => {
          if (!stopped) setTaken(found);
        },
        () => undefined, // a busy database keeps what was shown; the next change reads again
      );
    return () => {
      stopped = true;
    };
  }, [shiftId, changes, writes]);
  return taken;
}
