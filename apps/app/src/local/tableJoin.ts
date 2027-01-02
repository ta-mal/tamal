import type { Order } from '@tamal/api-client';
import type { LocalDb, SqlStatement } from '../db/types';
import { copyPlan, stableId } from './foldIds';
import type { Actor } from './orderDocs';
import { tabletOfStamp } from './serverClock';
import { discountedToCopy, mergeBlock, mergeNeedsManager, mergeOrders } from './transferDocs';

/**
 * #1259 (proposed, recommended default): two tablets that open one free table make two bills.
 * The tablet that made the folded bill joins it into the surviving one by itself, when that
 * needs nobody's PIN; everything else stays with the "Unir" banner. Pure rules first, then the
 * one command that reads, joins and saves in a single batch.
 *
 * #1268: three tablets in one second, each knowing only part of the table, can fold a bill into
 * one that is itself being folded; the tablet that made those dishes moves them on (`foldRescue.ts`).
 */

const earlier = (a: Order, b: Order): boolean =>
  Date.parse(a.opened_at) !== Date.parse(b.opened_at)
    ? Date.parse(a.opened_at) < Date.parse(b.opened_at)
    : a.id < b.id;

/** #1271: the server accepts an automatic join of sent dishes when the bills were opened this close. */
const AUTO_JOIN_WINDOW_MS = 5 * 60 * 1000;

/**
 * #1271 (proposed, recommended default): two bills of one table, opened at most 5 minutes apart,
 * neither with a payment, a discount (the order's or a dish's) or a split, join with no PIN even
 * when dishes were already sent, and the join says so (`automatic`). The server checks the same
 * facts (contract 5.1 rule 2d), so keep the two in step. A bill that was ever reopened still needs
 * a manager, as the server asks for its cancel.
 */
export function joinsWithSentDishes(source: Order, target: Order): boolean {
  const apart = Math.abs(Date.parse(source.opened_at) - Date.parse(target.opened_at));
  const plain = (order: Order) =>
    (order.payments ?? []).length === 0 &&
    order.discount == null &&
    order.split_mode === 'none' &&
    (order.lines ?? []).every((line) => line.discount == null);
  return (
    source.table_id != null &&
    source.table_id === target.table_id &&
    apart <= AUTO_JOIN_WINDOW_MS &&
    plain(source) &&
    plain(target) &&
    !mergeNeedsManager(source, true)
  );
}

/**
 * Whether `source` can fold into `target` with no one's PIN: nothing paid or discounted, no ticket
 * that failed to print (a dish that may be on paper must not be copied unsent), and either
 * nothing sent or the sent-dish exception above.
 */
export function foldsFreely(source: Order, target: Order): boolean {
  return (
    mergeBlock(source, target) === null &&
    (!mergeNeedsManager(source, false) || joinsWithSentDishes(source, target)) &&
    discountedToCopy(source).length === 0 &&
    !(source.events ?? []).some((event) => event.kind === 'print_failed')
  );
}

export interface JoinPlan {
  /** The bill that stays: the oldest. */
  survivor: Order;
  /** The bills that fold into it, newest first. Each one folds freely. */
  folded: Order[];
}

/**
 * What to do about the open bills of one table, or null when nothing joins by itself: fewer than
 * two bills, or a discount or a split on any (those stay for a person). The oldest bill stays
 * (its payments and all) and the newer ones fold into it. A bill that cannot fold freely
 * (dishes already sent, a payment, a failed ticket) is left out of `folded`.
 */
export function planJoin(orders: readonly Order[]): JoinPlan | null {
  const open = orders.filter((order) => order.status === 'open' && order.table_id != null);
  if (open.length < 2) return null;
  if (open.some((order) => order.discount != null || order.split_mode !== 'none')) return null;
  // The oldest bill always stays, paid or not: it is decided by facts set once, which every tablet
  // reads the same. A payment (which a tablet may not have pulled yet) never turns the direction
  // around: that could have two tablets fold each other's bill and cancel both. A newer bill
  // with a payment cannot fold (`mergeBlock`), so it stays for the band and the join sheet.
  const survivor = open.reduce((first, order) => (earlier(order, first) ? order : first));
  const folded = open
    .filter((order) => order.id !== survivor.id && foldsFreely(order, survivor))
    .sort((a, b) => (earlier(a, b) ? 1 : -1));
  return folded.length === 0 ? null : { survivor, folded };
}

/**
 * What the "Unir" of a table's banner does on this tablet. A bill is only ever folded by the
 * tablet that made it (so a dish is never copied twice, even when two tablets see the pair at
 * once): `tap` folds this tablet's own bills with one tap; `wait` shows the band with no button
 * because the only bills that fold freely were made by another tablet, which joins them by
 * itself; `sheet` opens the join sheet (a PIN is needed, a payment, a discount or a split).
 */
export function joinMode(
  orders: readonly Order[],
  deviceId: string,
  nowMs: number = Date.now(),
): 'tap' | 'wait' | 'sheet' {
  const plan = planJoin(orders);
  if (plan === null) return 'sheet';
  if (plan.folded.some((order) => order.device_id === deviceId)) return 'tap';
  // #1431: the maker has had its time and the bills are still apart (it may be off, closed or
  // out of range): any tablet that holds both bills may fold them, with a person's tap.
  return plan.folded.every((order) => !leftToMaker(order, nowMs)) ? 'tap' : 'wait';
}

/**
 * #1431 (proposed, recommended default): how long a bill that folds with nobody's PIN is left to
 * the tablet that made it, counted on this tablet's own clock from when it first saw the bill as
 * it is now. Its own tablet joins it within a couple of seconds; after this long another tablet
 * that holds both bills offers "Unir".
 */
export const OTHER_TABLET_WAIT_MS = 20_000;

/**
 * When this tablet first saw each bill as it is now (by this tablet's own clock): the wait counts
 * from there, never from instants another tablet wrote by its clock, which may be minutes off. A
 * bill that changes (a dish, an event, its status) starts its wait again.
 */
const seen = new Map<string, { signature: string; since: number }>();

/** Forgets what this tablet has seen of the bills (a test starts clean). */
export function forgetSeenBills(): void {
  seen.clear();
}

/** Whether `order`'s maker still has its time to fold it (`OTHER_TABLET_WAIT_MS`). */
function leftToMaker(order: Order, nowMs: number): boolean {
  const signature = `${order.status}:${(order.lines ?? []).length}:${(order.events ?? []).length}`;
  const known = seen.get(order.id);
  if (known?.signature === signature) return nowMs - known.since < OTHER_TABLET_WAIT_MS;
  seen.set(order.id, { signature, since: nowMs });
  return true;
}

/** The bill the join sheet starts from when "Unir" cannot join at one tap: the newest unpaid one. */
export function foldSource(orders: readonly Order[]): Order | undefined {
  const newestFirst = [...orders].sort((a, b) => (earlier(a, b) ? 1 : -1));
  return newestFirst.find((order) => (order.payments ?? []).length === 0) ?? newestFirst[0];
}

export interface JoinDeps {
  db: LocalDb;
  who: { by: string; deviceId: string };
  /** The stamping clock (`stampNow` in the app), read after the tickets in flight settled. */
  clock: () => number;
  /** Waits for a ticket on its way to the printer for the order. */
  settle: (orderId: string) => Promise<void>;
  read: (orderId: string) => Promise<Order | null>;
  save: (order: Order, nowMs: number) => SqlStatement[];
}

/**
 * Folds `source` into `survivor` as the band's join does (`auto` or `tap`), with nobody's PIN.
 * #1431: what a join writes has ids made from the two bills, so two tablets that fold the same
 * bill into the same one (a tap on two tablets at once, the maker coming back) write the same
 * dishes and events: the server adds them by id, once, and no dish is copied twice.
 */
export async function foldBill(
  source: Order,
  survivor: Order,
  step: Actor,
  how: 'auto' | 'tap',
): Promise<{ source: Order; target: Order }> {
  const plan = await copyPlan(source, survivor);
  // #1440: the `merged_in` event carries what its copies are (`data.copy_of`); two tablets that
  // saw the source differently write two events, so neither loses what its copies carry.
  const added = Object.values(plan)
    .map((spec) => spec.id)
    .filter((copyId) => !(survivor.lines ?? []).some((line) => line.id === copyId))
    .sort();
  // #1539 item 6b (proposed, recommended default): a fold that carries a take-off (a copy it
  // writes taken off) names those copies in its marks' ids, so a second fold of the same bill by
  // a tablet that had not seen the first keeps marks of its own: the server stores them beside
  // the first fold's and can tie the carried void to them (`carried_voids.py`). Two tablets that
  // saw the same take-offs still write one fold; the bill is cancelled once.
  const off = Object.values(plan)
    .filter((spec) => spec.voided)
    .map((spec) => spec.id)
    .sort();
  const carries = off.length === 0 ? [] : ['off', ...off];
  const eventIds = {
    merged_out: await stableId('merged_out', source.id, survivor.id, ...carries),
    cancelled: await stableId('cancelled', source.id, survivor.id),
    merged_in: await stableId('merged_in', source.id, survivor.id, ...added, ...carries),
  };
  return mergeOrders(source, survivor, step, {
    plan,
    eventIds,
    // A join of sent dishes with no PIN is the automatic rule's, even when a tap runs it:
    // the server accepts it only when it is marked so (#1271).
    // TODO: #2033 a tap fold with nothing sent is not marked, so a whole-bill discount another
    // tablet gave the survivor holds it `permission_missing` (`joined_discount`).
    automatic: how === 'auto' || mergeNeedsManager(source, false),
    sameParty: true,
  });
}

/**
 * Joins the open bills of one table as `planJoin` says, folding the bills this device made, and
 * for a person's tap also another tablet's bill its maker has left alone for
 * `OTHER_TABLET_WAIT_MS` (#1431), so a dish is not copied twice by two tablets in the same
 * seconds. `auto` is the tablet's own tidy-up and is
 * logged as automatic; `tap` is the "Unir" button. Returns the id of the bill that stays, or
 * null when nothing was folded.
 */
export async function joinTableBills(
  deps: JoinDeps,
  tableId: string,
  how: 'auto' | 'tap',
): Promise<string | null> {
  const { db } = deps;
  const rows = await db.query(`SELECT id FROM pos_order WHERE status = 'open' AND table_id = ?`, [
    tableId,
  ]);
  const orders: Order[] = [];
  for (const row of rows) {
    await deps.settle(String(row.id));
    const order = await deps.read(String(row.id));
    if (order !== null) orders.push(order);
  }
  const plan = planJoin(orders);
  if (plan === null) return null;
  const now = deps.clock();
  // TM-2153: the maker's wait is counted on the tablet's own clock, as the band (`joinMode`) counts
  // it; `now` is on the stamping clock, which is hours away on a tablet whose hour is wrong.
  const tabletNow = tabletOfStamp(now);
  // A person's tap also folds another tablet's bill the maker has left alone for a while (#1431);
  // the tablet's own tidy-up (`auto`) never does.
  const mine = plan.folded.filter(
    (order) =>
      order.device_id === deps.who.deviceId || (how === 'tap' && !leftToMaker(order, tabletNow)),
  );
  if (mine.length === 0) return null;
  let survivor = plan.survivor;
  const statements: SqlStatement[] = [];
  const pairs: [string, string][] = [];
  for (const [index, source] of mine.entries()) {
    // Each join is a millisecond-spaced step of its own: a clock only moves forward.
    const step: Actor = { ...deps.who, now: now + index * 10 };
    const joined = await foldBill(source, survivor, step, how);
    statements.push(...deps.save(joined.source, now));
    pairs.push([joined.source.id, joined.target.id]);
    survivor = joined.target;
  }
  statements.push(...deps.save(survivor, now));
  for (const [from, into] of pairs) {
    // Queue both as one, at the older waiting time of the two (#1014).
    statements.push({
      sql: `UPDATE order_pending SET queued_at = (
              SELECT MIN(queued_at) FROM order_pending WHERE order_id IN (?, ?)
            ) WHERE order_id IN (?, ?)`,
      params: [from, into, from, into],
    });
  }
  await db.batch(statements);
  return survivor.id;
}
