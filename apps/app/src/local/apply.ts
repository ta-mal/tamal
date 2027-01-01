import type {
  Area,
  CashMovement,
  Location,
  MenuCategory,
  MenuItem,
  ModifierGroup,
  Order,
  PosSnapshot,
  PosStaff,
  PullResponse,
  Shift,
  Station,
  Table,
} from '@tamal/api-client';
import { DATA_TABLES } from '../db/schema';
import { clearMarks, keepMarks, refusals } from './availability';
import { clearSold, pruneSold } from './topSellers';
import { WRITE_OFF_HELD_BY } from './handIn';
import { businessToday } from './orderDocs';
import { settleDoc } from './kitchenClose';
import { kitchenStatement, readKitchen } from './kitchenCloseDb';
import type { LocalDb, SqlStatement } from '../db/types';
import { redactCashMovement, redactOrderTexts, redactShiftTexts } from './redactText';
import { passedOverByPull, passedOverBySnapshot, WAITING_ORDERS, WAITING_SHIFTS } from './refetch';

/**
 * What the server sends, into the local database: a snapshot, or one page of a pull. Each is
 * ONE transaction that also moves the cursor, so the device holds either everything a page
 * brought and the cursor after it, or none of it and the cursor before it. Killed anywhere, the
 * next run asks for the same page again, and applying a page twice changes nothing.
 *
 * What the server sends replaces what the device holds, as it came (contract section 5.3),
 * except an order in `order_pending`: the device's copy is newer until the server confirms it.
 */

/** Where the device stands: whose data it holds and where its next pull starts. */
export interface Held {
  locationId: string;
  cursor: string;
}

const json = (value: unknown): string => JSON.stringify(value);

function state(key: string, value: string): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO local_state (key, value) VALUES (?, ?)`,
    params: [key, value],
  };
}

function category(c: MenuCategory): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO menu_category (id, sort_order, name, doc) VALUES (?, ?, ?, ?)`,
    params: [c.id, c.sort_order ?? 0, c.name, json(c)],
  };
}

function menuItem(m: MenuItem): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO menu_item (id, sort_order, name, category_id, price, doc)
          VALUES (?, ?, ?, ?, ?, ?)`,
    params: [m.id, m.sort_order ?? 0, m.name, m.category_id, m.price, json(m)],
  };
}

function named(table: 'modifier_group' | 'area' | 'station') {
  return (row: ModifierGroup | Area | Station): SqlStatement => ({
    sql: `INSERT OR REPLACE INTO ${table} (id, sort_order, name, doc) VALUES (?, ?, ?, ?)`,
    params: [row.id, 'sort_order' in row ? (row.sort_order ?? 0) : 0, row.name, json(row)],
  });
}

function floorTable(t: Table): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO floor_table (id, sort_order, name, area_id, doc)
          VALUES (?, ?, ?, ?, ?)`,
    params: [t.id, t.sort_order ?? 0, t.label, t.area_id, json(t)],
  };
}

/**
 * A person, without their PIN verifier. The verifiers stay sealed in the tablet's vault
 * (device/tablet.ts): a copy here, unsealed, would let a copy of the browser's files guess
 * every PIN offline.
 */
function staff(s: PosStaff, index: number): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO staff (id, sort_order, name, doc) VALUES (?, ?, ?, ?)`,
    params: [s.id, index, s.display_name, json({ ...s, pin: null })],
  };
}

function order(o: Order): SqlStatement {
  // An order this device changed and has not pushed (`order_pending`) is newer than the
  // server's copy: it stays as it is until #143 pushes it and the server's merge comes back.
  return {
    sql: `INSERT OR REPLACE INTO pos_order (id, status, table_id, doc)
          SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM order_pending WHERE order_id = ?)`,
    params: [o.id, o.status, o.table_id ?? null, json(redactOrderTexts(o)), o.id], // #912
  };
}

/**
 * An order a pull brings and passes over because this device changed it (`order`): it is
 * marked, and the cursor held before the first such page is kept, so the server's copy comes
 * again once the push is confirmed (`refetch.ts`, #720).
 */
const pulledOrder = (o: Order): SqlStatement[] => [
  order(o),
  ...passedOverByPull(WAITING_ORDERS, o.id),
];

function shift(s: Shift): SqlStatement {
  // Like an order: a shift this device opened or closed and has not pushed (`shift_pending`) is
  // newer than the server's copy, so a pull or snapshot never puts the old one back.
  return {
    sql: `INSERT OR REPLACE INTO pos_shift (id, status, doc)
          SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM shift_pending WHERE shift_id = ?)`,
    params: [s.id, s.status, json(redactShiftTexts(s)), s.id], // #912
  };
}

/** A shift a pull passes over, as an order (`pulledOrder`, #734). */
const pulledShift = (s: Shift): SqlStatement[] => [
  shift(s),
  ...passedOverByPull(WAITING_SHIFTS, s.id),
];

function cashMovement(c: CashMovement): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO pos_cash_movement (id, shift_id, doc)
          SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM cash_pending WHERE movement_id = ?)`,
    params: [c.id, c.shift_id, json(redactCashMovement(c)), c.id], // #912
  };
}

function deletions(table: string, ids: readonly string[] | undefined): SqlStatement[] {
  return (ids ?? []).map((rowId) => ({
    sql: `DELETE FROM ${table} WHERE id = ?`,
    params: [rowId],
  }));
}

/**
 * Every table emptied but the orders this device wrote and the server has not confirmed, with
 * the push on its way: those are sales, and only the server's confirmation removes them (#143).
 */
const PENDING_TABLES: ReadonlySet<string> = new Set([
  'order_pending',
  'push_batch',
  'shift_pending',
  'cash_pending',
  'cash_batch',
  'pin_session_pending', // #168: the proof of who made the sales that wait
  'availability_pending', // #1244: a manager's mark of a dish, until the server answers it
]);

const emptyAll = (keepCorteOrders = false): SqlStatement[] =>
  DATA_TABLES.flatMap((table): SqlStatement[] => {
    // #1427: a snapshot keeps the orders saved for a closed shift's corte (the shifts it no longer
    // lists lose theirs at its end, `dropKeptOrphans`); leaving the location drops them all.
    if (table === 'local_state' && keepCorteOrders) {
      return [{ sql: `DELETE FROM local_state WHERE key NOT LIKE '${KEPT_PREFIX}%'` }];
    }
    // The new snapshot passes over each waiting order and shift (or leaves it out), and no
    // cursor before it is kept (`refetch.ts`, #720, #734).
    if (table === 'order_pending') return [passedOverBySnapshot(WAITING_ORDERS)];
    if (table === 'shift_pending') return [passedOverBySnapshot(WAITING_SHIFTS)];
    if (PENDING_TABLES.has(table)) return [];
    if (table === 'pos_shift') {
      return [
        {
          // A waiting movement keeps its shift: the cash push finds the location through it
          // (`cashOutbox.ts`), so without it the movement would never be pushed (#748). A closed
          // shift whose close left a waiter's cash comes back in `left_shifts` (#1487).
          sql: `DELETE FROM pos_shift
                WHERE id NOT IN (SELECT shift_id FROM shift_pending)
                  AND id NOT IN (SELECT m.shift_id FROM cash_pending p
                                 JOIN pos_cash_movement m ON m.id = p.movement_id)`,
        },
        {
          // What stays now is the old copy of a shift only a waiting movement names (#755). The
          // snapshot lists every open shift of the location and replaces each it brings, so one
          // still held here as open is not open on the server: it stays for the cash push's
          // location only, and no reader takes it for an open shift. A later pull that brings
          // the shift's true copy replaces it. A shift in `shift_pending` is this device's own
          // newer change and keeps its status.
          sql: `UPDATE pos_shift SET status = 'stale'
                WHERE status = 'open' AND id NOT IN (SELECT shift_id FROM shift_pending)`,
        },
      ];
    }
    if (table === 'pos_cash_movement') {
      return [
        {
          sql: `DELETE FROM pos_cash_movement
                 WHERE id NOT IN (SELECT movement_id FROM cash_pending)`,
        },
      ];
    }
    if (table === 'pos_order') {
      return [
        { sql: `DELETE FROM pos_order WHERE id NOT IN (SELECT order_id FROM order_pending)` },
      ];
    }
    return [{ sql: `DELETE FROM ${table}` }];
  });

/**
 * A pull brings every order the server merged, open or not. The device keeps at least what a
 * snapshot would bring (`open_orders` and `shift_orders`, pos-core `orders_of_open_shifts`),
 * for the open shifts' counts (#675). An order that is closed or cancelled goes unless a
 * payment of it is
 * - into a shift the device holds as open, or
 * - one whose drawer the device cannot tell (`drawer_of`): taken after its shift's close (by
 *   `>=`: `julianday` keeps milliseconds only), or into a shift the device does not hold. Its
 *   drawer may be an open shift, or one that opens later within the reach, so it stays while
 *   a shift is open (of the named shift's register when the device holds that shift, else any),
 *   or until the server's clock is past that reach.
 * A superset of the server's rule. It runs on the page that ends the pull (`has_more` false),
 * when every shift up to the cursor is in (a shift changed after its orders comes on a later
 * page), in that page's transaction and after its shifts. `json_each` and `julianday` are
 * SQLite's own, on every driver.
 */
// An order in `order_pending` (this device's changes the server has not confirmed, pushed or
// not: `outbox.ts` removes the row only on the server's answer) is never pruned.
// #1268: nor is a cancelled bill that was folded away (`merged_into_order_id`) while a dish still
// stands on it, for a day: the tablet that put the dish there moves it on (`foldRescue.ts`) and
// only then does the bill go.
/** pos-core `NEXT_DRAWER_REACH`: the most calendar days a closed shift's next drawer may be. */
const DRAWER_REACH_DAYS = 14;

// #1507 (proposed): nor is one of the location's business today (`today`, the server's clock in
// the location's time zone, its cutoff applied; the next day too, against a clock skew, never a
// later one): the snapshot's `shift_orders` brings them since contract 0.97.0, for the waiter's
// "Mi turno". When the device cannot tell its business today, nothing is kept for it.
// TODO: #1629 keep a join's source bill while the bill it joined is open (its dishes' origins).
// TM-1844 (proposed): "business today" is the last of CLOSED_BILL_DAYS business days kept, so a
// waiter finds a regular's last order in "Cuentas cerradas"; the server sends them the same way
// (`sync_read.py` `_DAY_ORDERS`).
const CLOSED_BILL_DAYS = 7;
function pruneOrders(serverTime: string, today: string | null): SqlStatement {
  const tomorrow =
    today === null
      ? null
      : new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const earliest =
    today === null
      ? null
      : new Date(Date.parse(`${today}T00:00:00Z`) - (CLOSED_BILL_DAYS - 1) * 86_400_000)
          .toISOString()
          .slice(0, 10);
  return {
    sql: `DELETE FROM pos_order
          WHERE status IN ('closed', 'cancelled')
            AND id NOT IN (SELECT order_id FROM order_pending)
            AND (? IS NULL
                 OR COALESCE(json_extract(pos_order.doc, '$.business_date'), '') < ?
                 OR json_extract(pos_order.doc, '$.business_date') > ?)
            AND NOT (
              status = 'cancelled'
              AND json_extract(pos_order.doc, '$.merged_into_order_id') IS NOT NULL
              AND COALESCE(
                    julianday(?) - julianday(json_extract(pos_order.doc, '$.cancelled_at')), 0
                  ) <= 1
              AND EXISTS (
                SELECT 1 FROM json_each(pos_order.doc, '$.lines') AS stranded
                WHERE json_extract(stranded.value, '$.void') IS NULL
                  AND json_extract(stranded.value, '$.superseded_by') IS NULL)
            )
            AND NOT EXISTS (
              SELECT 1 FROM json_each(pos_order.doc, '$.payments') AS payment
              LEFT JOIN pos_shift AS named
                ON named.id = json_extract(payment.value, '$.shift_id')
              WHERE named.status = 'open'
                 OR (((named.id IS NULL OR named.status = 'stale')
                      OR julianday(json_extract(payment.value, '$.created_at'))
                         >= julianday(json_extract(named.doc, '$.close.at')))
                     AND (EXISTS (SELECT 1 FROM pos_shift AS live
                                  WHERE live.status = 'open'
                                    AND (named.id IS NULL OR named.status = 'stale'
                                         OR json_extract(live.doc, '$.device_id')
                                            = json_extract(named.doc, '$.device_id')))
                          OR julianday(?) - julianday(json_extract(payment.value, '$.created_at'))
                             <= ?)))`,
    // +2: a cutoff or time-zone change may put the next drawer hours past 15 days (#697).
    params: [today, earliest, tomorrow, serverTime, serverTime, DRAWER_REACH_DAYS + 2],
  };
}

/**
 * A closed shift goes, with its cash movements, once it closed more than the reach (with the
 * orders' margin) before the server's clock and no order the device keeps has a payment that
 * names it (#697). Open and recent closed shifts stay: they may be the drawer of a payment still
 * to come. Runs after `pruneOrders`, on the same page.
 */
/**
 * #1576 (proposed, "propina-tuya"): a payout of a waiter's card tips that names a payment of an
 * order this device keeps stays, though its own shift went (the snapshot sends it the same way,
 * `_TIP_PAYOUTS`): without it her Mi turno would show those tips owed and a cashier would pay
 * them again.
 */
const PAYS_A_KEPT_TIP = `(json_extract(doc, '$.kind') = 'tip_payout' AND EXISTS (
      SELECT 1 FROM json_each(pos_cash_movement.doc, '$.covers_payment_ids') AS k,
        pos_order, json_each(pos_order.doc, '$.payments') AS pay
      WHERE json_extract(pay.value, '$.id') = k.value))`;
const NOTHING_KEEPS_SHIFT = `id NOT IN (SELECT shift_id FROM shift_pending)
    AND id NOT IN (SELECT m.shift_id FROM cash_pending p JOIN pos_cash_movement m
                   ON m.id = p.movement_id)
    AND NOT EXISTS (
      SELECT 1 FROM pos_order, json_each(pos_order.doc, '$.payments') AS payment
      WHERE json_extract(payment.value, '$.shift_id') = pos_shift.id)`;

/**
 * A shift a snapshot marked 'stale' (#755) was kept only for its waiting movements (the cash
 * push finds the location through it). It goes, with its movements, as soon as nothing keeps it:
 * no close or movement of it waiting (refused ones too: they were never confirmed) and no order
 * the device keeps paid into it (#763). The cash push runs this when it confirms a movement.
 */
export function pruneStaleShifts(): SqlStatement[] {
  const stale = `status = 'stale' AND ${NOTHING_KEEPS_SHIFT}`;
  // #1511 (skeptic review): as `pruneShifts`, a receipt that names a shift staying here stays,
  // with its corrections: without it the device would show that cash as owed again
  const staying = `SELECT id FROM pos_shift WHERE NOT (${stale})`;
  const named = `SELECT r.id FROM pos_cash_movement AS r
                 WHERE json_extract(r.doc, '$.from_shift_id') IN (${staying})`;
  return [
    {
      sql: `DELETE FROM pos_cash_movement
            WHERE id NOT IN (SELECT movement_id FROM cash_pending)
              AND shift_id IN (SELECT id FROM pos_shift WHERE ${stale})
              AND COALESCE(json_extract(doc, '$.from_shift_id'), '') NOT IN (${staying})
              AND COALESCE(json_extract(doc, '$.corrects_id'), '') NOT IN (${named})
              AND NOT ${PAYS_A_KEPT_TIP}`,
    },
    { sql: `DELETE FROM pos_shift WHERE ${stale}` },
  ];
}

/** #1427: the `local_state` key of the orders kept for a closed shift's corte (`corteKept.ts`). */
export const KEPT_PREFIX = 'corte_orders:';

/** The orders kept for a corte go with their shift. */
const dropKeptOrphans = (): SqlStatement => ({
  sql: `DELETE FROM local_state
        WHERE key LIKE '${KEPT_PREFIX}%'
          AND substr(key, ${KEPT_PREFIX.length + 1}) NOT IN (SELECT id FROM pos_shift)`,
});

/**
 * #1496 (proposed): the cash the close of this `pos_shift` row left with a waiter
 * (`ShiftClose.hand_ins_left`) is not all received: her amount there is above what the receipts
 * the device holds that name the shift received, their corrections applied, never below 0
 * (`leftHandIns`, the server's `left_owed`). #1502 (proposed): plus what a manager wrote off of it
 * (`write_off`, never below 0 either), so a shift whose cash is all written off goes too. #1505:
 * a receipt, correction or write-off the server refused (`cash_pending.refused`) counts for
 * nothing (`STANDING_MOVEMENTS`): the server stored none of it, so the shift stays owed.
 */
const NOT_REFUSED = (alias: string) =>
  `${alias}.id NOT IN (SELECT movement_id FROM cash_pending WHERE refused IS NOT NULL)`;
// none of the server's hold flags on it (`crossStands`, `writeOffStands`)
const HELD = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM json_each(${alias}.doc, '$.flags') AS f
    WHERE f.value IN (${WRITE_OFF_HELD_BY.map((f) => `'${f}'`).join(', ')}))`;
// #1527: a receipt or correction the server held as not a manager's counts for nothing
// (`receivedAfterClose`)
const LEFT_RECEIVED = `MAX(0, COALESCE((
      SELECT SUM(json_extract(r.doc, '$.amount') + COALESCE((
        SELECT SUM(json_extract(c.doc, '$.amount')) FROM pos_cash_movement AS c
        WHERE json_extract(c.doc, '$.kind') = 'correction'
          AND json_extract(c.doc, '$.corrects_id') = r.id
          AND ${NOT_REFUSED('c')} AND ${HELD('c')}), 0))
      FROM pos_cash_movement AS r
      WHERE json_extract(r.doc, '$.kind') = 'cash_in'
        AND json_extract(r.doc, '$.covers_payment_ids') IS NULL /* #1511: no receipt of an open shift */
        AND json_extract(r.doc, '$.from_shift_id') = pos_shift.id
        AND json_extract(r.doc, '$.from_staff_id') = json_extract(h.value, '$.staff_id')
        AND ${NOT_REFUSED('r')} AND ${HELD('r')}), 0))`;
// #1502: a standing write-off (`writeOffStands`: none the server held), never corrected
const LEFT_WRITTEN_OFF = `COALESCE((
      SELECT SUM(json_extract(r.doc, '$.amount')) FROM pos_cash_movement AS r
      WHERE json_extract(r.doc, '$.kind') = 'write_off'
        AND ${NOT_REFUSED('r')}
        AND json_extract(r.doc, '$.from_shift_id') = pos_shift.id
        AND json_extract(r.doc, '$.from_staff_id') = json_extract(h.value, '$.staff_id')
        AND NOT EXISTS (SELECT 1 FROM json_each(r.doc, '$.flags') AS f
                        WHERE f.value IN (${WRITE_OFF_HELD_BY.map((f) => `'${f}'`).join(', ')}))
    ), 0)`;
/**
 * #1521 (proposed, "como-el-corte"): what the close left with her read as the corte reads it now
 * (`leftPending`): with the payments it lists (`HandInLeft.payments`), less those other drawers'
 * standing receipts cover (none the server held or refused), plus what those receipts, their
 * standing corrections applied, fell short of and what the shift's own receipts fell short of
 * (`short`), less what the own ones received above theirs (`spare`). A close from before v0.100.0
 * (no payments) leaves its amount.
 */
const AWAY = (alias: string) => `json_extract(${alias}.doc, '$.kind') = 'cash_in'
        AND json_extract(${alias}.doc, '$.covers_payment_ids') IS NOT NULL
        AND json_extract(${alias}.doc, '$.from_shift_id') = pos_shift.id
        AND ${alias}.shift_id <> pos_shift.id
        AND json_extract(${alias}.doc, '$.from_staff_id') = json_extract(h.value, '$.staff_id')
        AND ${NOT_REFUSED(alias)} AND ${HELD(alias)}`;
// a standing correction of such a receipt, in the receipt's shift (as the snapshot sends it)
const AWAY_FIX = (alias: string) => `json_extract(${alias}.doc, '$.kind') = 'correction'
          AND json_extract(${alias}.doc, '$.corrects_id') = r.id AND ${alias}.shift_id = r.shift_id
          AND ${NOT_REFUSED(alias)} AND ${HELD(alias)}`;
// TODO: #1529 a receipt's corrected total no lower than 0
const AWAY_NAMED = `COALESCE((
      SELECT SUM(json_extract(r.doc, '$.amount') + COALESCE((
        SELECT SUM(json_extract(c.doc, '$.amount')) FROM pos_cash_movement AS c
        WHERE ${AWAY_FIX('c')}), 0))
      FROM pos_cash_movement AS r WHERE ${AWAY('r')}), 0)`;
// security review: never more than the close said plus what such corrections lowered
const AWAY_LOWERED = `COALESCE((
      SELECT SUM(-json_extract(c.doc, '$.amount'))
      FROM pos_cash_movement AS r JOIN pos_cash_movement AS c ON ${AWAY_FIX('c')}
      WHERE ${AWAY('r')} AND json_extract(c.doc, '$.amount') < 0), 0)`;
const AWAY_WORTH = `COALESCE((
      SELECT SUM(json_extract(x.value, '$.amount')) FROM json_each(h.value, '$.payments') AS x
      WHERE EXISTS (
        SELECT 1 FROM pos_cash_movement AS r, json_each(r.doc, '$.covers_payment_ids') AS k
        WHERE ${AWAY('r')} AND k.value = json_extract(x.value, '$.payment_id'))), 0)`;
const LISTED = `COALESCE((
      SELECT SUM(json_extract(x.value, '$.amount')) FROM json_each(h.value, '$.payments') AS x), 0)`;
const GAP = `(${AWAY_WORTH} - ${AWAY_NAMED})`;
// a close that says more than its payments and `short` could make is read by its amount
const LEFT_NOW = `(CASE WHEN json_type(h.value, '$.payments') = 'array'
      AND json_extract(h.value, '$.amount')
        <= ${LISTED} + COALESCE(json_extract(h.value, '$.short'), 0)
    THEN MAX(0, MIN(json_extract(h.value, '$.amount') + ${AWAY_LOWERED},
      ${LISTED} - ${AWAY_WORTH} + MAX(0,
      COALESCE(json_extract(h.value, '$.short'), 0) + ${GAP}
      - MIN(COALESCE(json_extract(h.value, '$.spare'), 0), MAX(0, ${GAP})))))
    ELSE json_extract(h.value, '$.amount') END)`;
const LEFT_OWED = `EXISTS (
    SELECT 1 FROM json_each(pos_shift.doc, '$.close.hand_ins_left') AS h
    WHERE ${LEFT_NOW} > ${LEFT_RECEIVED} + ${LEFT_WRITTEN_OFF})`;

function pruneShifts(serverTime: string): SqlStatement[] {
  // #1496: a closed shift whose left cash is still owed stays, whatever its age, as the
  // snapshot's `left_shifts` keeps sending it
  const old = `((status = 'closed'
    AND julianday(?) - julianday(json_extract(doc, '$.close.at')) > ?
    AND NOT ${LEFT_OWED})
    OR status = 'stale')
    AND ${NOTHING_KEEPS_SHIFT}`;
  const params = [serverTime, DRAWER_REACH_DAYS + 2];
  // The shifts go first, judged once with every movement still here (#1496 review: deleting
  // receipts first made a shift they had paid off read as owed, and stay).
  const named = `SELECT r.id FROM pos_cash_movement AS r
                 WHERE json_extract(r.doc, '$.from_shift_id') IN (SELECT id FROM pos_shift)`;
  return [
    { sql: `DELETE FROM pos_shift WHERE ${old}`, params },
    {
      // Then the movements of no shift held. Like an order (`pruneOrders`): what this device
      // wrote and the server has not confirmed (`cash_pending`, refused ones too) is never
      // pruned, whatever the server's clock says (#748); a waiting movement keeps its shift as
      // well. #1496: a receipt that names a shift still held stays, though its own shift went,
      // and so do its corrections: without them the device would show that cash as owed.
      sql: `DELETE FROM pos_cash_movement
            WHERE id NOT IN (SELECT movement_id FROM cash_pending)
              AND shift_id NOT IN (SELECT id FROM pos_shift)
              AND COALESCE(json_extract(doc, '$.from_shift_id'), '') NOT IN (SELECT id FROM pos_shift)
              AND COALESCE(json_extract(doc, '$.corrects_id'), '') NOT IN (${named})
              AND NOT ${PAYS_A_KEPT_TIP}`,
    },
    dropKeptOrphans(),
  ];
}

/**
 * The location's data, whole: everything the device held before goes in the same transaction,
 * except sales written here that the server has not confirmed. Those of another location (the
 * tablet was paired elsewhere since) stay too, off this location's floor (`readFloor`), and go
 * when it is paired there again (`outbox.ts`). The sync engine pushes before it asks for one.
 */
export async function applySnapshot(db: LocalDb, snapshot: PosSnapshot): Promise<void> {
  await db.batch([
    ...emptyAll(true),
    ...snapshot.menu_categories.map(category),
    ...snapshot.menu_items.map(menuItem),
    keepMarks(),
    ...snapshot.modifier_groups.map(named('modifier_group')),
    ...snapshot.areas.map(named('area')),
    ...snapshot.tables.map(floorTable),
    ...snapshot.stations.map(named('station')),
    ...snapshot.staff.map(staff),
    ...snapshot.open_orders.map(order),
    ...snapshot.shift_orders.map(order),
    ...snapshot.open_shifts.map(shift),
    ...(snapshot.payment_shifts ?? []).map(shift),
    // #1487: the closed shifts that left a waiter's cash, so Caja and her Mi turno keep it (the
    // receipts that name them come in `cash_movements`)
    ...(snapshot.left_shifts ?? []).map(shift),
    ...snapshot.cash_movements.map(cashMovement),
    dropKeptOrphans(),
    state('location', json(snapshot.location)),
    // #1837: the kitchen's last call or close that stands (none from an older server: open)
    kitchenStatement(snapshot.kitchen ?? null),
    state('settings', json(snapshot.settings)),
    state('tenant', json(snapshot.tenant)),
    state('snapshot_at', snapshot.generated_at),
    state('location_id', snapshot.location.id),
    state('cursor', snapshot.cursor),
  ]);
}

/** One page of a pull, with its cursor. Refused on a device that holds no snapshot. */
export async function applyPull(db: LocalDb, page: PullResponse): Promise<void> {
  if ((await readHeld(db)) === null) throw new Error('A pull needs a snapshot first.');
  const c = page.changes;
  // #1507: the location's business today by the server's clock, for `pruneOrders`
  const [held] = await db.query(`SELECT value FROM local_state WHERE key = 'location'`);
  const location =
    c.location ?? (held === undefined ? null : (JSON.parse(String(held.value)) as Location));
  const today = location === null ? null : businessToday(location, page.server_time);
  // #1837: every page says the kitchen mark that stands; one older than what this tablet holds
  // (an answer of its own that arrived first) never takes it back. None (an older server): open.
  const kitchen = settleDoc(await readKitchen(db), c.kitchen);
  // The server lists each id once per page; deletions go last, as the contract's "then".
  await db.batch([
    ...(c.menu_categories?.upserts ?? []).map(category),
    ...(c.menu_items?.upserts ?? []).map(menuItem),
    keepMarks(),
    ...(c.modifier_groups?.upserts ?? []).map(named('modifier_group')),
    ...(c.areas?.upserts ?? []).map(named('area')),
    ...(c.tables?.upserts ?? []).map(floorTable),
    ...(c.stations?.upserts ?? []).map(named('station')),
    ...(c.staff?.upserts ?? []).map(staff),
    ...(c.orders ?? []).flatMap(pulledOrder),
    ...(c.shifts ?? []).flatMap(pulledShift),
    ...(c.cash_movements ?? []).map(cashMovement),
    ...deletions('menu_category', c.menu_categories?.deleted_ids),
    ...deletions('menu_item', c.menu_items?.deleted_ids),
    ...deletions('modifier_group', c.modifier_groups?.deleted_ids),
    ...deletions('area', c.areas?.deleted_ids),
    ...deletions('floor_table', c.tables?.deleted_ids),
    ...deletions('station', c.stations?.deleted_ids),
    ...deletions('staff', c.staff?.deleted_ids),
    ...(c.location ? [state('location', json(c.location))] : []),
    ...(c.settings ? [state('settings', json(c.settings))] : []),
    kitchenStatement(kitchen),
    ...(page.has_more
      ? []
      : [
          pruneOrders(page.server_time, today),
          ...pruneShifts(page.server_time),
          pruneSold(page.server_time),
        ]),
    state('cursor', page.cursor),
  ]);
}

/** Whose data the device holds and its cursor; null when it holds none. */
export async function readHeld(db: LocalDb): Promise<Held | null> {
  const rows = await db.query(
    `SELECT key, value FROM local_state WHERE key IN ('location_id', 'cursor')`,
  );
  const value = (key: string) => rows.find((row) => row.key === key)?.value;
  const locationId = value('location_id');
  const cursor = value('cursor');
  return typeof locationId === 'string' && typeof cursor === 'string'
    ? { locationId, cursor }
    : null;
}

/**
 * Where the next pull starts, read after the push (which may send it back, #720); null when
 * the device has no cursor or a confirmed push needs a new snapshot (`snapshot_due`).
 */
export async function readCursor(
  db: LocalDb,
  /** True: the cursor the device holds, whatever a pending `snapshot_due` says (#735). */
  ignoreSnapshotDue = false,
): Promise<string | null> {
  const rows = await db.query(
    `SELECT key, value FROM local_state WHERE key IN ('cursor', 'snapshot_due')`,
  );
  if (!ignoreSnapshotDue && rows.some((row) => row.key === 'snapshot_due')) return null;
  const cursor = rows.find((row) => row.key === 'cursor')?.value;
  return typeof cursor === 'string' ? cursor : null;
}

/**
 * The tablet left its location: nothing of it stays on the device but the sales the server has
 * not confirmed (the menu, the staff, the floor and the server's orders go). The sync engine
 * says how many stayed (`forget`).
 */
export async function clearLocal(db: LocalDb): Promise<void> {
  // A mark of a dish belongs to the location it was made at: it never goes to another one.
  // #1762: and a "Lista para servir" tap a closed page left is of that location's tablet too.
  await db.batch([...emptyAll(), clearSold(), clearMarks(), { sql: `DELETE FROM serve_held` }]);
  refusals.say(null); // and so does the notice of a refusal
}
