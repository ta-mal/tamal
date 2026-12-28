import {
  type Centavos,
  centavos,
  hasPermission,
  type Order,
  type Permission,
  type Shift,
} from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { LocalDb } from '../db/types';
import { readPaymentShift } from './queries';
import { staffNamesOf } from './shiftStore';
import { localDb, useSyncState } from './store';
import { localWrites } from './writes';

/**
 * #1954 (proposed, recommended default "caja-cerrada", waiter loop r83): whether this tablet's
 * own drawer is open. A tablet with no open shift of its own charges into the location's open
 * shift it holds (`readPaymentShift`; contract 03 section 5.5 and the #1250 decision: "into the
 * cashier's shift", listed in that corte's hand-in line), and with none open it cannot charge
 * at all (`no_open_shift`). The cashier was told neither: Mesas said nothing and Caja said the
 * shift was needed "para empezar a cobrar".
 */
export interface DrawerState {
  /** An open shift of this location was opened on this tablet. */
  mine: boolean;
  /** With none of its own: the open shift a charge here goes into, and its opener's name. */
  other: { shiftId: string; name: string | null } | null;
}

/** The state of this tablet's drawer from the shift a payment here would go into. */
export function drawerStateOf(
  payShift: Shift | null,
  deviceId: string,
  names: ReadonlyMap<string, string>,
): DrawerState {
  if (payShift === null) return { mine: false, other: null };
  if (payShift.device_id === deviceId) return { mine: true, other: null };
  return {
    mine: false,
    other: { shiftId: payShift.id, name: names.get(payShift.opened_by) ?? null },
  };
}

export async function readDrawerState(db: LocalDb, deviceId: string): Promise<DrawerState> {
  const payShift = await readPaymentShift(db, deviceId);
  const names =
    payShift === null || payShift.device_id === deviceId ? new Map() : await staffNamesOf(db);
  return drawerStateOf(payShift, deviceId, names);
}

/**
 * "Caja cerrada" is for who may open this tablet's shift (`pos.shift`), once the tablet holds
 * its first download (before it, no shift is known and the chip would only blink).
 */
export function showsDrawerClosed(
  permissions: readonly Permission[],
  state: DrawerState | null,
): boolean {
  return state !== null && !state.mine && hasPermission(permissions, 'pos.shift');
}

let lastRead: { deviceId: string; state: DrawerState } | null = null;

/**
 * This tablet's drawer, read again when a sync or a write changed the local data. Null until
 * read, and while the tablet has no download yet.
 */
export function useDrawerState(deviceId: string | null): DrawerState | null {
  const { changes, hasSnapshot } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  // The last state read on this tablet: a pay sheet that opens starts from it instead of
  // blinking its cash fields in and out while it reads (skeptic review R1)
  const [state, setState] = useState<DrawerState | null>(() =>
    lastRead !== null && lastRead.deviceId === deviceId ? lastRead.state : null,
  );
  useEffect(() => {
    if (deviceId === null || hasSnapshot !== true) {
      setState(null);
      return undefined;
    }
    let stopped = false;
    void localDb()
      .then((db) => readDrawerState(db, deviceId))
      .then(
        (found) => {
          lastRead = { deviceId, state: found };
          if (!stopped) setState(found);
        },
        () => undefined, // a busy database keeps what was shown; the next change reads again
      );
    return () => {
      stopped = true;
    };
  }, [deviceId, hasSnapshot, changes, writes]);
  return state;
}

/** How long a tap on "Caja cerrada" keeps Caja's "Fondo de caja" waiting to take the focus. */
const FOCUS_FOR_MS = 5000;
let focusAskedAt: number | null = null;

/** "Caja cerrada · Abrir turno" was tapped: Caja's opening form focuses "Fondo de caja". */
export function askFloatFocus(nowMs: number = Date.now()): void {
  focusAskedAt = nowMs;
}

/** True once, for the opening form that mounts within a few seconds of the tap. */
export function takeFloatFocus(nowMs: number = Date.now()): boolean {
  const asked = focusAskedAt;
  focusAskedAt = null;
  return asked !== null && nowMs - asked >= 0 && nowMs - asked <= FOCUS_FOR_MS;
}

/** Cash this tablet took into another register's open drawer before opening its own. */
export interface EarlyCash {
  shiftId: string;
  openedBy: string;
  /** Amount and tip of the live cash payments, in centavos (the drawer holds both). */
  amount: Centavos;
}

/**
 * The cash payments this tablet made (`Payment.device_id`) into another open shift of the
 * location, live (not reversed), not a waiter's cash at the table (that one is received with
 * "Recibir"), and before this tablet's own open shift opened (any, while it has none). That
 * drawer's corte counts them (contract 5.5 rule 3, hand-in line); this tablet only says so.
 */
export function earlyCashOf(
  orders: readonly Order[],
  shifts: readonly Shift[],
  deviceId: string,
  locationId: string,
): EarlyCash[] {
  const open = shifts.filter((s) => s.status === 'open' && s.location_id === locationId);
  const own = open
    .filter((s) => s.device_id === deviceId)
    .sort((a, b) => Date.parse(b.opened_at) - Date.parse(a.opened_at))[0];
  const others = new Map(open.filter((s) => s.device_id !== deviceId).map((s) => [s.id, s]));
  const before = own === undefined ? Infinity : Date.parse(own.opened_at);
  const sums = new Map<string, Centavos[]>();
  for (const order of orders) {
    if (order.location_id !== locationId) continue;
    for (const p of order.payments ?? []) {
      if (p.device_id !== deviceId || p.method !== 'cash' || p.at_table === true) continue;
      if (p.reversal != null || !others.has(p.shift_id)) continue;
      if (!(Date.parse(p.created_at) < before)) continue;
      sums.set(p.shift_id, [...(sums.get(p.shift_id) ?? []), p.amount, p.tip ?? centavos(0)]);
    }
  }
  return [...sums.entries()]
    .map(([shiftId, parts]) => ({
      shiftId,
      openedBy: others.get(shiftId)?.opened_by ?? '',
      amount: cappedSum(parts),
    }))
    .filter((row) => row.amount > 0)
    .sort((a, b) => (a.shiftId < b.shiftId ? -1 : 1));
}

export async function readEarlyCash(db: LocalDb, deviceId: string): Promise<EarlyCash[]> {
  const [loc] = await db.query(`SELECT value FROM local_state WHERE key = 'location_id'`);
  if (loc === undefined) return [];
  const shifts = (await db.query(`SELECT doc FROM pos_shift WHERE status = 'open'`)).map(
    (row) => JSON.parse(String(row.doc)) as Shift,
  );
  if (!shifts.some((s) => s.device_id !== deviceId)) return [];
  // Only the orders with a cash payment of this tablet are parsed: this is read at every change
  const orders = (
    await db.query(
      `SELECT doc FROM pos_order WHERE EXISTS (
         SELECT 1 FROM json_each(doc, '$.payments') AS p
          WHERE json_extract(p.value, '$.device_id') = ?
            AND json_extract(p.value, '$.method') = 'cash')`,
      [deviceId],
    )
  ).map((row) => JSON.parse(String(row.doc)) as Order);
  return earlyCashOf(orders, shifts, deviceId, String(loc.value));
}
