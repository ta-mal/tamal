import {
  type Area,
  hasPermission,
  type Location,
  type MenuCategory,
  type MenuItem,
  type ModifierGroup,
  type Order,
  type PosStaff,
  type Shift,
  type SoldOut,
  type Station,
  type Table,
} from '@tamal/api-client';
import type { TicketContext } from '@tamal/tickets';
import type { LocalDb } from '../db/types';
import { type JoinedInto, joinedTablesOf } from './joinedTables';
import { OFF_MENU_PIN_ABOVE } from './orderDocs';
import { readTopSellersOfDay } from './topSellers';
import { awaitingPickup, handedOutAtMs } from './handedOut';
import { stampNow } from './serverClock';
import { standingWalkout, walkoutAmount } from './walkout';

/** What screens read from the local database. Never the network: the POS answers from here. */

export interface MenuEntry {
  id: string;
  name: string;
  /** Centavos, with IVA. */
  price: number;
  /** False when it is sold out today ('86'). */
  available: boolean;
  /** #1728: the mark that keeps it sold out (who, since, until when); absent when for sale. */
  soldOut?: SoldOut;
  /** #1877: what the menu says about the dish; Cocina's search finds an ingredient in it. */
  description?: string;
  /** TM-2191: the station its ticket goes to; "Agotar" opens on the screen's own station's dishes. */
  stationId?: string;
}

export interface MenuSection {
  id: string;
  name: string;
  items: MenuEntry[];
}

/**
 * TM-1934: the categories a manager has not hidden, in the order they set (`sort_order`, then
 * name, then id). A hidden one (`is_active` false) is not a tab and its dishes cannot be sold.
 */
async function shownCategories(db: LocalDb): ReturnType<LocalDb['query']> {
  const rows = await db.query(
    `SELECT id, name, doc FROM menu_category ORDER BY sort_order, name, id`,
  );
  return rows.filter((r) => (JSON.parse(String(r.doc)) as MenuCategory).is_active !== false);
}

/**
 * The menu as the POS shows it: categories in their order with their items in theirs. Archived
 * items are left out, and so is a category with nothing left in it.
 */
export async function readMenu(db: LocalDb): Promise<MenuSection[]> {
  const categories = await shownCategories(db);
  const items = await db.query(
    `SELECT category_id, doc FROM menu_item ORDER BY sort_order, name, id`,
  );
  const byCategory = new Map<string, MenuEntry[]>();
  for (const row of items) {
    const m = JSON.parse(String(row.doc)) as MenuItem;
    if (m.is_active === false) continue;
    if (m.off_menu === true) continue; // #1930: never marked, never listed as sold out
    const list = byCategory.get(m.category_id) ?? [];
    const available = m.is_available !== false;
    list.push({
      id: m.id,
      name: m.name,
      price: m.price,
      available,
      ...(m.description != null && m.description !== '' ? { description: m.description } : {}),
      ...(m.station_id != null ? { stationId: m.station_id } : {}),
      // #1728: who marked it, since when, and when "Por hoy" ends (the "Agotados" list)
      ...(!available && m.sold_out != null ? { soldOut: m.sold_out } : {}),
    });
    byCategory.set(m.category_id, list);
  }
  return categories
    .map((c) => ({
      id: String(c.id),
      name: String(c.name),
      items: byCategory.get(String(c.id)) ?? [],
    }))
    .filter((c) => c.items.length > 0);
}

export interface CatalogSection {
  id: string;
  name: string;
  items: MenuItem[];
}

export interface Catalog {
  sections: CatalogSection[];
  /** The modifier groups, by id, that the dishes name. */
  groups: Readonly<Record<string, ModifierGroup>>;
  /** Ids of the dishes sold by weight, archived ones too: an order may still name them (#749). */
  weightItems: ReadonlySet<string>;
  /** #1930: ids of the hidden "Fuera de menú" items, archived ones too: the bill tells them apart. */
  offMenuItems?: ReadonlySet<string>;
  /** Dish ids sold most in the last 14 days, most first: the "Lo más pedido" tab (#1243). */
  topSellers: readonly string[];
}

/** The ids of every dish sold by weight in the local menu, archived ones included. */
export async function readWeightItems(db: LocalDb): Promise<ReadonlySet<string>> {
  const ids = new Set<string>();
  for (const row of await db.query(`SELECT doc FROM menu_item`)) {
    const item = JSON.parse(String(row.doc)) as MenuItem;
    if (item.sold_by_weight === true) ids.add(item.id);
  }
  return ids;
}

/** #1930: the ids of the menu's off-menu items ("Fuera de menú"), archived ones too. */
export async function readOffMenuItems(db: LocalDb): Promise<ReadonlySet<string>> {
  const ids = new Set<string>();
  for (const row of await db.query(`SELECT doc FROM menu_item`)) {
    const item = JSON.parse(String(row.doc)) as MenuItem;
    if (item.off_menu === true) ids.add(item.id);
  }
  return ids;
}

/** #1626: the dishes this tablet's menu holds agotado (sold out) now. */
export async function readSoldOutItems(db: LocalDb): Promise<ReadonlySet<string>> {
  const ids = new Set<string>();
  for (const row of await db.query(`SELECT doc FROM menu_item`)) {
    const item = JSON.parse(String(row.doc)) as MenuItem;
    if (item.is_available === false) ids.add(item.id);
  }
  return ids;
}

/** The menu with everything the order screen needs: whole dishes and their modifier groups. */
export async function readCatalog(db: LocalDb): Promise<Catalog> {
  const categories = await shownCategories(db);
  const items = await db.query(`SELECT doc FROM menu_item ORDER BY sort_order, name, id`);
  const groupRows = await db.query(`SELECT doc FROM modifier_group`);
  const byCategory = new Map<string, MenuItem[]>();
  const offMenuItems = new Set<string>();
  for (const row of items) {
    const item = JSON.parse(String(row.doc)) as MenuItem;
    if (item.off_menu === true) offMenuItems.add(item.id);
    if (item.is_active === false) continue;
    byCategory.set(item.category_id, [...(byCategory.get(item.category_id) ?? []), item]);
  }
  const groups: Record<string, ModifierGroup> = {};
  for (const row of groupRows) {
    const group = JSON.parse(String(row.doc)) as ModifierGroup;
    if (group.is_active !== false) groups[group.id] = group;
  }
  return {
    sections: categories
      .map((c) => ({
        id: String(c.id),
        name: String(c.name),
        items: byCategory.get(String(c.id)) ?? [],
      }))
      .filter((c) => c.items.length > 0),
    groups,
    weightItems: await readWeightItems(db),
    offMenuItems,
    // #1770: one order for the whole business day
    topSellers: await readTopSellersOfDay(db, Date.now()),
  };
}

/**
 * A hook for browser tests (#1348): a page may define `window.tamalReadGate`, called with the
 * name of a read before it runs; a promise it returns holds that read until it settles. Tests
 * hold a read by its name here, not by the text of its SQL. Nothing defines it in the app.
 */
function readGate(name: string): Promise<void> | undefined {
  if (typeof window === 'undefined') return undefined;
  const gate = (window as { tamalReadGate?: (name: string) => Promise<void> | undefined })
    .tamalReadGate;
  return gate?.(name);
}

/** One order as the device holds it (the server's copy, or this device's newer one). */
export async function readOrder(db: LocalDb, orderId: string): Promise<Order | null> {
  // Only a page that defines the gate waits here; the app never does (no extra tick).
  const held = readGate('readOrder');
  if (held !== undefined) await held;
  const rows = await db.query(`SELECT doc FROM pos_order WHERE id = ?`, [orderId]);
  const [row] = rows;
  return row === undefined ? null : (JSON.parse(String(row.doc)) as Order);
}

async function readState<T>(db: LocalDb, key: string): Promise<T | null> {
  const [row] = await db.query(`SELECT value FROM local_state WHERE key = ?`, [key]);
  return row === undefined ? null : (JSON.parse(String(row.value)) as T);
}

/** The stations of this location in their order: where the kitchen's tickets go. */
/**
 * How far back the floor lists closed checks (TM-1844, was 12 hours with #727): a week, so a
 * regular's last order is found. The tablet keeps that many business days (`apply.ts`).
 */
export const CLOSED_CHECKS_DAYS = 7;
/** #1817: how far back "Para llevar" on Mesas lists the paid take-outs waiting for "Entregar". */
export const CLOSED_CHECKS_HOURS = 12;
/**
 * #1817: rows read past the cap, for the bags waiting on "Para llevar" that the list leaves out
 * (they are on Mesas instead), so the cap and its "Más de" still count closed checks only.
 */
const CLOSED_CHECKS_READ_AHEAD = 200;

/**
 * The most closed checks the list holds: a week of a very busy room (500 a day), never unbounded.
 * A list that reaches it says "Más de 3,500 cuentas" (#1983): nothing is cut without saying so.
 */
export const CLOSED_CHECKS_CAP = 3500;

/**
 * What "Cuentas cerradas" draws and searches of a closed check (#1983): a card, not the whole
 * document. A week of a busy room is 1,000 bills of about 5 KB each, read again on every change
 * of Mesas; the card is a few hundred bytes. The bill itself is read when it is opened.
 */
export interface ClosedCheck {
  id: string;
  folio: string;
  channel: Order['channel'];
  table_id: string | null;
  table_label: string | null;
  name: string | null;
  assigned_to: string;
  opened_by: string;
  closed_at: string;
  /** #1817: when a take-out was handed over ("Entregar"), ISO; null for any other bill or not yet. */
  handed_out_at: string | null;
  /** `due` is what a closed bill still owes (#1988, "Falta cobrar"); 0 when nothing is. */
  totals: { total: number; due: number };
  /** TM-2342: the walkout that stands on this bill (what was let go, and the manager's staff id), or null. */
  walkout: { amount: number; by: string | null } | null;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** #1994: what a closed bill still owes, less a standing walkout (`closedDue`'s rule). */
function owedOf(due: unknown, walkoutDoc: unknown): number {
  const owed = Number(due ?? 0);
  if (typeof walkoutDoc !== 'string') return owed;
  return Math.max(0, owed - walkoutAmount(JSON.parse(walkoutDoc) as Order));
}

/** TM-2342: the standing walkout of a bill read whole (`walkout_doc`), for its card. */
function walkoutOfDoc(walkoutDoc: unknown): ClosedCheck['walkout'] {
  if (typeof walkoutDoc !== 'string') return null;
  const order = JSON.parse(walkoutDoc) as Order;
  const amount = walkoutAmount(order);
  return amount > 0 ? { amount, by: standingWalkout(order)?.authorized_by ?? null } : null;
}

/**
 * The closed checks of this location that closed within the last 7 days (before `nowMs`),
 * newest first (#727, TM-1844), as cards (#1983). A check reopened is open again, so it is not
 * here. At most one more than `CLOSED_CHECKS_CAP`: that one is never drawn, it only tells the
 * list to say "Más de 3,500".
 */
export async function readClosedChecks(db: LocalDb, nowMs: number): Promise<ClosedCheck[]> {
  const since = nowMs - CLOSED_CHECKS_DAYS * 24 * 3600_000;
  const pickupSince = nowMs - CLOSED_CHECKS_HOURS * 3600_000;
  const rows = await db.query(
    `SELECT id,
            json_extract(doc, '$.folio') AS folio,
            json_extract(doc, '$.channel') AS channel,
            json_extract(doc, '$.table_id') AS table_id,
            json_extract(doc, '$.table_label') AS table_label,
            json_extract(doc, '$.name') AS name,
            json_extract(doc, '$.assigned_to') AS assigned_to,
            json_extract(doc, '$.opened_by') AS opened_by,
            json_extract(doc, '$.closed_at') AS closed_at,
            json_extract(doc, '$.totals.total') AS total,
            json_extract(doc, '$.totals.due') AS due,
            -- #1817: a take-out's "Entregar" instants (the card says when it went out).
            CASE WHEN json_extract(doc, '$.channel') = 'takeout' THEN
              (SELECT json_group_array(json_extract(e.value, '$.at')) FROM json_each(doc, '$.events') e
                WHERE json_extract(e.value, '$.kind') = 'picked_up') END AS picked_up_ats,
            -- #1817: only a take-out not handed over, closed within "Para llevar"'s 12 hours, may
            -- wait there: only its whole bill is read (as text, a day earlier, as
            -- readAwaitingPickup; the exact window is read below on the instants).
            CASE WHEN json_extract(doc, '$.channel') = 'takeout'
                  AND json_extract(doc, '$.closed_at') >= ?
                  AND NOT EXISTS (SELECT 1 FROM json_each(doc, '$.events') e
                                   WHERE json_extract(e.value, '$.kind') = 'picked_up')
                 THEN doc END AS waiting_doc,
            -- #1994: a bill that still owes and was walked out on: its whole bill is read, so
            -- what the manager let go (walkoutAmount) is no longer owed on the card.
            CASE WHEN json_extract(doc, '$.totals.due') > 0
                  AND EXISTS (SELECT 1 FROM json_each(doc, '$.events') e
                               WHERE json_extract(e.value, '$.kind') = 'walked_out')
                 THEN doc END AS walkout_doc
       FROM pos_order WHERE status = 'closed'
        AND json_extract(doc, '$.location_id') = (SELECT value FROM local_state WHERE key = 'location_id')
        AND julianday(json_extract(doc, '$.closed_at')) >= julianday(?)
      ORDER BY json_extract(doc, '$.closed_at') DESC, id LIMIT ?`,
    // #1817: read past the cap, so the bags waiting on "Para llevar" (dropped below) never cut
    // the closed checks short of it.
    [
      new Date(pickupSince - 24 * 3600_000).toISOString(),
      new Date(since).toISOString(),
      CLOSED_CHECKS_CAP + 1 + CLOSED_CHECKS_READ_AHEAD,
    ],
  );
  return (
    rows
      // #1817: a paid take-out not handed over yet is on Mesas' "Para llevar" instead, while
      // "Para llevar" lists it (its 12 hours); an older one stays here, so no bill is lost.
      .filter((row) => {
        if (typeof row.waiting_doc !== 'string') return true;
        const order = JSON.parse(row.waiting_doc) as Order;
        return !(Date.parse(order.closed_at ?? '') >= pickupSince && awaitingPickup(order));
      })
      .map((row): ClosedCheck => {
        const ats =
          typeof row.picked_up_ats === 'string' ? (JSON.parse(row.picked_up_ats) as unknown[]) : [];
        // The same rule as `handedOutAtMs`: the earliest instant that reads.
        const out = handedOutAtMs({
          events: ats.map((at) => ({ kind: 'picked_up', at: typeof at === 'string' ? at : '' })),
        } as unknown as Pick<Order, 'events'>);
        return {
          id: text(row.id),
          folio: text(row.folio),
          channel: text(row.channel) as Order['channel'],
          table_id: textOrNull(row.table_id),
          table_label: textOrNull(row.table_label),
          name: textOrNull(row.name),
          assigned_to: text(row.assigned_to),
          opened_by: text(row.opened_by),
          closed_at: text(row.closed_at),
          handed_out_at: out === null ? null : new Date(out).toISOString(),
          totals: { total: Number(row.total ?? 0), due: owedOf(row.due, row.walkout_doc) },
          walkout: walkoutOfDoc(row.walkout_doc),
        };
      })
      .filter((check) => Date.parse(check.closed_at) >= since)
      .slice(0, CLOSED_CHECKS_CAP + 1)
  );
}

/** TM-2151: the most closed bills `readClosedSince` reads, a long day's worth and more. */
const CLOSED_SINCE_READ = 2000;

/**
 * TM-2151: every closed bill of this location with two payments or more (a check charged twice has
 * at least two) that closed within the last 12 hours, newest first, take-outs waiting for pickup
 * included and apart from the floor's list and its cap (a check charged twice stays in Alertas and Caja until the extra
 * payment is taken back, however many bills close after it). Bills paid once are never read: this
 * runs again on every sync and every write.
 */
// TODO: #2163 read Caja's corte by the extra payment's shift_id, for drawers open over 12 hours.
export async function readClosedSince(
  db: LocalDb,
  // TM-2153: now on the clock `closed_at` is stamped on, not the tablet's own
  nowMs: number = stampNow(),
): Promise<Order[]> {
  const rows = await db.query(
    `SELECT doc FROM pos_order WHERE status = 'closed'
        AND json_extract(doc, '$.location_id') = (SELECT value FROM local_state WHERE key = 'location_id')
        AND COALESCE(json_array_length(doc, '$.payments'), 0) > 1
      ORDER BY json_extract(doc, '$.closed_at') DESC, id LIMIT ?`,
    [CLOSED_SINCE_READ],
  );
  const since = nowMs - CLOSED_CHECKS_HOURS * 3600_000;
  return rows
    .map((row) => JSON.parse(String(row.doc)) as Order)
    .filter((order) => Date.parse(order.closed_at ?? '') >= since);
}

/**
 * #1817 "para-llevar-en-mesas": this location's take-outs paid before pickup and not handed over
 * yet ("Entregar"), closed within the last 12 hours, oldest first.
 */
export async function readAwaitingPickup(db: LocalDb, nowMs: number): Promise<Order[]> {
  const since = nowMs - CLOSED_CHECKS_HOURS * 3600_000;
  const rows = await db.query(
    `SELECT doc FROM pos_order WHERE status = 'closed'
        AND json_extract(doc, '$.channel') = 'takeout'
        AND json_extract(doc, '$.location_id') = (SELECT value FROM local_state WHERE key = 'location_id')
        AND json_extract(doc, '$.closed_at') >= ?
      ORDER BY json_extract(doc, '$.closed_at'), id`,
    // Compared as text, so a day earlier: an instant written with another offset is not lost;
    // the exact window is read below on the instants themselves.
    [new Date(since - 24 * 3600_000).toISOString()],
  );
  return rows
    .map((row) => JSON.parse(String(row.doc)) as Order)
    .filter((order) => Date.parse(order.closed_at ?? '') >= since && awaitingPickup(order))
    .sort((a, b) => Date.parse(a.closed_at ?? '') - Date.parse(b.closed_at ?? ''));
}

/**
 * The orders a Cocina screen reads (TM-1407): this location's open orders, and those touched in
 * the last day (a table paid a minute after its dishes went out still has them on the fire).
 */
export async function readKitchenOrders(db: LocalDb, nowMs: number): Promise<Order[]> {
  const rows = await db.query(
    `SELECT doc FROM pos_order
      WHERE json_extract(doc, '$.location_id') = (SELECT value FROM local_state WHERE key = 'location_id')
        AND (status = 'open' OR json_extract(doc, '$.updated_at') >= ?)
      ORDER BY json_extract(doc, '$.opened_at'), id`,
    [new Date(nowMs - 24 * 3600_000).toISOString()],
  );
  return rows.map((row) => JSON.parse(String(row.doc)) as Order);
}

/**
 * #1571: everybody on the staff list the server sent (its sync members: a person it deactivates
 * or moves leaves the list), each with whether they hold `pos.kitchen`. Whose "Listo" and
 * "Revisado" count on a screen (`checksAllergy`, `marksReady`).
 */
export async function readKitchenStaff(db: LocalDb): Promise<Map<string, boolean>> {
  const rows = await db.query(`SELECT doc FROM staff ORDER BY sort_order, id`);
  return kitchenStaffOf(rows.map((row) => JSON.parse(String(row.doc)) as PosStaff));
}

/** #1580: each person of the staff list's name, for whose event Cocina asks a manager to vouch. */
export async function readStaffNames(db: LocalDb): Promise<Map<string, string>> {
  const rows = await db.query(`SELECT doc FROM staff`);
  const people = rows.map((row) => JSON.parse(String(row.doc)) as PosStaff);
  return new Map(people.map((person) => [person.id, person.display_name]));
}

/** Each person of the staff list with whether they hold `pos.kitchen` (#1571). */
function kitchenStaffOf(people: readonly PosStaff[]): Map<string, boolean> {
  return new Map(
    people.map((person) => [person.id, hasPermission(person.permissions, 'pos.kitchen')]),
  );
}

export async function readStations(db: LocalDb): Promise<Station[]> {
  const rows = await db.query(`SELECT doc FROM station ORDER BY sort_order, name, id`);
  return rows
    .map((row) => JSON.parse(String(row.doc)) as Station)
    .filter((station) => station.is_active !== false);
}

/** What a ticket needs that is not on the order, read from the snapshot (no network). */
export async function readTicketContext(db: LocalDb): Promise<TicketContext | null> {
  const location = await readState<Location>(db, 'location');
  if (location === null) return null;
  const tenant = await readState<{ name: string }>(db, 'tenant');
  const settings = await readState<{ void_reasons?: { code: string; label_es: string }[] }>(
    db,
    'settings',
  );
  const staff: Record<string, string> = {};
  for (const row of await db.query(`SELECT id, name FROM staff`)) {
    staff[String(row.id)] = String(row.name);
  }
  return {
    businessName: tenant?.name ?? location.name,
    location,
    staff,
    reasons: Object.fromEntries((settings?.void_reasons ?? []).map((r) => [r.code, r.label_es])),
    weightItems: await readWeightItems(db),
    offMenuItems: await readOffMenuItems(db),
  };
}

/** What the void sheet and the crossed-out lines need: the reasons to pick and who is who. */
export interface VoidInfo {
  reasons: { code: string; label: string }[];
  /** The reasons a discount or courtesy can give (#169). */
  discountReasons: { code: string; label: string }[];
  names: Record<string, string>;
  /** The location's time zone: the hour a line was sent reads the same as on the printed ticket. */
  timeZone: string | null;
  /** #1201: the location's own quick notes; empty means the starter list of the app. */
  quickNotes: string[];
  /** #1201: the location turned seats on: the order shows the seat strip. */
  seatsEnabled: boolean;
  /** #1930: the most a dish not on the menu may cost a unit without a manager's PIN (centavos). */
  offMenuPinAbove: number;
}

export async function readVoidInfo(db: LocalDb): Promise<VoidInfo> {
  const location = await readState<Location>(db, 'location');
  const settings = await readState<{
    void_reasons?: { code: string; label_es: string }[];
    discount_reasons?: { code: string; label_es: string }[];
  }>(db, 'settings');
  const names: Record<string, string> = {};
  for (const row of await db.query(`SELECT id, name FROM staff`)) {
    names[String(row.id)] = String(row.name);
  }
  return {
    reasons: (settings?.void_reasons ?? []).map((r) => ({ code: r.code, label: r.label_es })),
    discountReasons: (settings?.discount_reasons ?? []).map((r) => ({
      code: r.code,
      label: r.label_es,
    })),
    names,
    timeZone: location?.timezone ?? null,
    quickNotes: location?.quick_notes ?? [],
    seatsEnabled: location?.seats_enabled ?? false,
    offMenuPinAbove: location?.off_menu_pin_above ?? OFF_MENU_PIN_ABOVE,
  };
}

export interface FloorTable {
  table: Table;
  /** Its open orders: none when the table is free, more than one when two were opened. */
  orders: Order[];
  /** TM-1830: an open bill on another table took this table in ("Unida a Mesa 5"). */
  joinedInto?: JoinedInto | undefined;
  /** TM-1830: the tables bills of this one took in ("Mesa 5 + 6"). */
  holds?: readonly Table[] | undefined;
}

export interface FloorArea {
  area: Area;
  tables: FloorTable[];
}

export interface Floor {
  areas: FloorArea[];
  /** Open orders with no table on the floor: takeout, quick sales, or a table archived since. */
  elsewhere: Order[];
  /** Staff names by id, for "who has this table". */
  names: Readonly<Record<string, string>>;
  /** Active people who may take orders (`pos.sell`): who an order can be handed to (#170). */
  waiters: readonly { id: string; name: string }[];
  /** #1543: the location's active stations: only kitchen ones hold a tile's "En cocina". */
  stations?: readonly Station[];
  /**
   * #1573: the staff list with who holds `pos.kitchen`: a tile's "Lista para servir" counts a
   * "Listo" as Cocina does (`marksReady`).
   */
  kitchen?: ReadonlyMap<string, boolean>;
  /** #1903: the dishes agotado on this tablet's menu now: a tile's "Agotado: Pozole". */
  soldOut?: ReadonlySet<string>;
}

/**
 * The floor as the POS shows it: active areas and tables in their order, each table with its
 * open orders. Closed orders kept for a shift's cash are not on the floor.
 */
export async function readFloor(db: LocalDb): Promise<Floor> {
  const areaRows = await db.query(`SELECT doc FROM area ORDER BY sort_order, name, id`);
  const tableRows = await db.query(`SELECT doc FROM floor_table ORDER BY sort_order, name, id`);
  const orderRows = await db.query(
    // Only this location's: an unconfirmed sale of a location the tablet left stays (#143).
    `SELECT doc FROM pos_order WHERE status = 'open'
        AND json_extract(doc, '$.location_id') = (SELECT value FROM local_state WHERE key = 'location_id')
      ORDER BY json_extract(doc, '$.opened_at'), id`,
  );
  const staffRows = await db.query(`SELECT doc FROM staff`);

  const byTable = new Map<string, Order[]>();
  const loose: Order[] = [];
  const tableIds = new Set<string>();
  const areas = areaRows
    .map((row) => JSON.parse(String(row.doc)) as Area)
    .filter((area) => area.is_active !== false);
  const areaIds = new Set(areas.map((area) => area.id));
  const tables = tableRows
    .map((row) => JSON.parse(String(row.doc)) as Table)
    .filter((table) => table.is_active !== false && areaIds.has(table.area_id));
  for (const table of tables) tableIds.add(table.id);
  for (const row of orderRows) {
    const order = JSON.parse(String(row.doc)) as Order;
    if (order.table_id != null && tableIds.has(order.table_id)) {
      byTable.set(order.table_id, [...(byTable.get(order.table_id) ?? []), order]);
    } else {
      loose.push(order);
    }
  }
  const names: Record<string, string> = {};
  const waiters: { id: string; name: string }[] = [];
  const people = staffRows.map((row) => JSON.parse(String(row.doc)) as PosStaff);
  for (const person of people) {
    names[person.id] = person.display_name;
    if (person.is_active && hasPermission(person.permissions, 'pos.sell')) {
      waiters.push({ id: person.id, name: person.display_name });
    }
  }
  waiters.sort((a, b) => a.name.localeCompare(b.name, 'es'));
  const joins = await joinedTablesOf([...byTable.values()].flat(), tables, (orderId) =>
    readOrder(db, orderId),
  );
  return {
    waiters,
    areas: areas.map((area) => ({
      area,
      tables: tables
        .filter((table) => table.area_id === area.id)
        .map((table) => {
          const joinedInto = joins.into.get(table.id);
          const holds = joins.holds.get(table.id);
          return {
            table,
            orders: byTable.get(table.id) ?? [],
            ...(joinedInto === undefined ? {} : { joinedInto }),
            ...(holds === undefined ? {} : { holds }),
          };
        }),
    })),
    elsewhere: loose,
    names,
    stations: await readStations(db),
    kitchen: kitchenStaffOf(people),
    soldOut: await readSoldOutItems(db),
  };
}

/** The tip percents the location offers (`PosSettings.tip_presets_pct`), as decimal strings. */
export async function readTipPresets(db: LocalDb): Promise<string[]> {
  const [row] = await db.query(`SELECT value FROM local_state WHERE key = 'settings'`);
  if (row === undefined) return [];
  const settings = JSON.parse(String(row.value)) as { tip_presets_pct?: string[] };
  return settings.tip_presets_pct ?? [];
}

/** #1399: a card terminal of the location, as `PosSettings.card_terminals` gives it. */
export interface CardTerminal {
  id: string;
  name: string;
  starts_on: string;
  ends_on?: string | null | undefined;
}

/** #1399: the location's card terminals (`PosSettings.card_terminals`), ended ones too. */
export async function readCardTerminals(db: LocalDb): Promise<CardTerminal[]> {
  const [row] = await db.query(`SELECT value FROM local_state WHERE key = 'settings'`);
  if (row === undefined) return [];
  const settings = JSON.parse(String(row.value)) as { card_terminals?: CardTerminal[] };
  return settings.card_terminals ?? [];
}

/**
 * The shift a payment taken here goes into: an open shift of this location opened on this
 * tablet, else the latest one opened (then the lowest id). Null when none is open: the cash
 * has no drawer to go to. #1511 (proposed, "cualquier-turno"): kept, so the charge never waits:
 * a waiter's cash at the table charged into an older open shift is received by any open shift's
 * cashier (`crossHandIns.ts`), and her Mi turno names the shift it counts in.
 */
export async function readPaymentShift(db: LocalDb, deviceId: string): Promise<Shift | null> {
  const rows = await db.query(
    `SELECT doc FROM pos_shift WHERE status = 'open'
        AND json_extract(doc, '$.location_id') = (SELECT value FROM local_state WHERE key = 'location_id')`,
  );
  const shifts = rows.map((row) => JSON.parse(String(row.doc)) as Shift);
  const mine = shifts.filter((each) => each.device_id === deviceId);
  const pool = mine.length > 0 ? mine : shifts;
  const latest = [...pool].sort(
    (a, b) => Date.parse(b.opened_at) - Date.parse(a.opened_at) || (a.id < b.id ? -1 : 1),
  );
  return latest[0] ?? null;
}
