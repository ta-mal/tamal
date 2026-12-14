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
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { LocalDb, SqlStatement } from '../db/types';
import { type PosContextValue, usePosContext } from '../modules/pos/PosContext';
import { type Actor, PosError } from './orderDocs';
import { readState, serially, writable } from './orderStore';
import {
  closeShift,
  correctMovement,
  expectedCash,
  type MovementInput,
  openShift,
  recordMovement,
} from './shiftDocs';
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
 */

export interface CashDesk {
  /** This tablet's open shift. */
  shift: Shift;
  /** Oldest first; corrections are entries of their own. */
  movements: CashMovement[];
  /** Float + cash taken + movements. Never shown before the count (the blind close). */
  expected: Centavos;
}

export interface ShiftCommands {
  open(openingFloat: number): Promise<Shift>;
  record(input: Omit<MovementInput, 'shiftId'>): Promise<CashMovement>;
  correct(
    movementId: string,
    input: { rightAmount: number; reasonCode: string; note?: string | null },
  ): Promise<CashMovement>;
  /** Closes this tablet's shift with the counted drawer. The difference is saved, not shown here. */
  close(input: { counted: readonly DenominationCount[]; note: string | null }): Promise<Shift>;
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

async function movementsOf(db: LocalDb, shiftId: string): Promise<CashMovement[]> {
  const rows = await db.query(`SELECT doc FROM pos_cash_movement WHERE shift_id = ?`, [shiftId]);
  return rows
    .map((row) => JSON.parse(String(row.doc)) as CashMovement)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1));
}

/** Every payment of the shift, from the orders on the device. */
export async function paymentsOfShift(db: LocalDb, shiftId: string): Promise<Payment[]> {
  const rows = await db.query(
    `SELECT payment.value AS payment
       FROM pos_order, json_each(pos_order.doc, '$.payments') AS payment
      WHERE json_extract(payment.value, '$.shift_id') = ?`,
    [shiftId],
  );
  return rows.map((row) => JSON.parse(String(row.payment)) as Payment);
}

/** The orders of the shift as the device holds them (for the corte). */
export async function ordersOfShift(db: LocalDb, shiftId: string): Promise<Order[]> {
  const rows = await db.query(
    `SELECT doc FROM pos_order WHERE EXISTS (
       SELECT 1 FROM json_each(pos_order.doc, '$.payments') AS payment
        WHERE json_extract(payment.value, '$.shift_id') = ?)`,
    [shiftId],
  );
  return rows.map((row) => JSON.parse(String(row.doc)) as Order);
}

/** The state of this tablet's drawer, or null when no shift is open on it. */
export async function readCashDesk(db: LocalDb, deviceId: string): Promise<CashDesk | null> {
  const shift = await myShift(db, deviceId);
  if (shift === null) return null;
  const movements = await movementsOf(db, shift.id);
  const expected = expectedCash(shift, await paymentsOfShift(db, shift.id), movements);
  return { shift, movements, expected };
}

function saveShift(shift: Shift, nowMs: number): SqlStatement[] {
  return [
    {
      sql: `INSERT OR REPLACE INTO pos_shift (id, status, doc) VALUES (?, ?, ?)`,
      params: [shift.id, shift.status, JSON.stringify(shift)],
    },
    {
      sql: `INSERT INTO shift_pending (shift_id, rev, queued_at) VALUES (?, 1, ?)
            ON CONFLICT (shift_id) DO UPDATE SET rev = rev + 1, refused = NULL`,
      params: [shift.id, nowMs],
    },
  ];
}

function saveMovement(movement: CashMovement, nowMs: number): SqlStatement[] {
  return [
    {
      sql: `INSERT INTO pos_cash_movement (id, shift_id, doc) VALUES (?, ?, ?)`,
      params: [movement.id, movement.shift_id, JSON.stringify(movement)],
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

  /** A command on this tablet's open shift. */
  function onOpenShift<T>(
    permission: string,
    work: (db: LocalDb, shift: Shift, actor: Actor) => Promise<T>,
  ): Promise<T> {
    return serially(async () => {
      const db = await writable(database);
      await can(db, who.staffId, permission);
      const shift = await myShift(db, who.deviceId);
      if (shift === null)
        throw new PosError('no_open_shift', 'no cash shift is open on this tablet');
      return work(db, shift, actorAt(clock()));
    });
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

    record: (input) =>
      onOpenShift('pos.cash_movement', async (db, shift, actor) => {
        const movement = recordMovement({ ...input, shiftId: shift.id }, actor);
        await db.batch(saveMovement(movement, actor.now));
        notifyWrite();
        return movement;
      }),

    correct: (movementId, input) =>
      onOpenShift('pos.cash_movement', async (db, shift, actor) => {
        const all = await movementsOf(db, shift.id);
        const original = all.find((m) => m.id === movementId);
        if (original === undefined) {
          throw new PosError('not_found', `movement ${movementId} is not on this shift`);
        }
        const fix = correctMovement(original, all, input, actor);
        await db.batch(saveMovement(fix, actor.now));
        notifyWrite();
        return fix;
      }),

    close: (input) =>
      onOpenShift('pos.shift', async (db, shift, actor) => {
        const expected = expectedCash(
          shift,
          await paymentsOfShift(db, shift.id),
          await movementsOf(db, shift.id),
        );
        const closed = closeShift(shift, { ...input, expected }, actor);
        await db.batch(saveShift(closed, actor.now));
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
/**
 * Reads the local database and hands the answer over; a failed read (the database busy with the
 * sync's own write) is tried again up to five times, 500 ms apart, so a screen never stays on
 * the old answer (#720). Returns the function that stops it: nothing is handed over after that.
 */
export function readAgain<T>(read: () => Promise<T>, found: (answer: T) => void): () => void {
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const attempt = (n: number) => {
    read().then(
      (answer) => {
        if (!stopped) found(answer);
      },
      () => {
        if (!stopped && n < 5)
          retry = setTimeout(() => {
            attempt(n + 1);
          }, 500);
      },
    );
  };
  attempt(0);
  return () => {
    stopped = true;
    clearTimeout(retry);
  };
}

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
    return readAgain(
      () => localDb().then((db) => readCashDesk(db, deviceId)),
      (desk) => {
        setState({ desk, ready: true });
      },
    );
  }, [deviceId, changes, writes]);
  return state;
}
