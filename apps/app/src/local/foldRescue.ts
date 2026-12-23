import type { Order, OrderLine } from '@tamal/api-client';
import { counts } from '@tamal/money';
import { type Actor, eventOf, instantOf, PosError, placeNewDish, saved, uuidv7 } from './orderDocs';
import { dishLines, foldOrigin, stableId, stillHolds } from './foldIds';
import type { JoinDeps } from './tableJoin';

/**
 * #1268 (proposed, recommended default): three tablets that open one table in the same second,
 * each knowing only part of it, can fold a bill into one that another tablet is folding at that
 * moment (B folds into A while C, which has pulled only B, folds into B). C's dishes then sit on
 * a bill that is cancelled and the open bill charges too little. A tablet cannot know in advance
 * (it may be offline), so the one that made the dishes moves them on once it sees where the
 * cancelled bill went (`merged_into_order_id`, followed through any chain to a bill that is still
 * open). Only the maker moves its own dishes, so a dish is never copied twice. The move is the
 * join's own: a void of the dish (not prepared) and a copy on the open bill with the same
 * `sent_at`, at one instant, marked automatic. The cancelled bill is not cancelled again.
 *
 * The server accepts the chain with sent dishes with no PIN (contract rule 2d, #1393); a menu price
 * changed since the sale still goes to a manager's review as `price_changed`.
 */

/** How far back a cancelled bill is looked at: the pull's prune keeps it a day (`apply.ts`), so a little longer. */
const LOOK_BACK_MS = 48 * 60 * 60 * 1000;
/** A chain of folds longer than this is not followed (it can only be a loop). */
const MAX_CHAIN = 8;

/**
 * The dishes `deviceId` made that still stand on a bill that was folded away: a cancelled bill
 * with a `merged` cancel and no payment, with no discount on them (a discount needs a manager's
 * proof bound to the copy; those stay for review).
 */
export function strandedDishes(order: Order, deviceId: string): OrderLine[] {
  if (order.status !== 'cancelled' || order.merged_into_order_id == null) return [];
  if ((order.payments ?? []).length > 0 || order.discount != null) return [];
  const merged = (order.events ?? []).some(
    (event) => event.kind === 'cancelled' && event.data?.reason === 'merged',
  );
  if (!merged) return [];
  const mine = (order.lines ?? []).filter((line) => counts(line) && line.device_id === deviceId);
  // A dish under the menu's floor that a manager allowed has a proof bound to its own id: its
  // copy cannot carry it, and the server checks a copy against the menu.
  return mine.some((line) => line.discount != null || line.price_approval != null) ? [] : mine;
}

/**
 * Moves `lines` of the cancelled `source` onto the open `target`: each is voided on the source
 * (reason `merged`, not prepared) and copied on the target, both at one instant, with `merged_out`
 * and `merged_in` events marked automatic. The source stays cancelled, merged into where it went.
 */
export function moveStranded(
  source: Order,
  target: Order,
  lines: readonly OrderLine[],
  actor: Actor,
  copyIds: Readonly<Record<string, string>> = {},
): { source: Order; target: Order } {
  if (target.status !== 'open') {
    throw new PosError('order_not_open', 'only an open order can take the dishes');
  }
  if (target.checks.every((check) => check.in_split === false)) {
    throw new PosError('not_found', 'the order has no check to join into');
  }
  const at = instantOf(actor.now);
  const ids = new Set(lines.map((line) => line.id));
  const copies: OrderLine[] = lines.map((line) => ({
    ...line,
    id: copyIds[line.id] ?? uuidv7(actor.now),
    // #1289, #1369: placed as a new dish is: its seat's check, else the first unpaid check.
    ...placeNewDish(target, line.seat),
    created_at: at,
    created_by: actor.by,
    device_id: actor.deviceId,
    price_approval: null,
    replaces_line_id: null,
    superseded_by: null,
    void: null,
    discount: null,
    changed_at: { check: null, discount: null },
  }));
  const movedSource = saved(
    source,
    at,
    {
      lines: (source.lines ?? []).map((line) =>
        ids.has(line.id)
          ? {
              ...line,
              void: {
                at,
                by: actor.by,
                authorized_by: null,
                reason_code: 'merged',
                note: null,
                was_prepared: false,
              },
            }
          : line,
      ),
    },
    [eventOf('merged_out', actor, at, { into_order_id: target.id, automatic: true })],
  );
  const movedTarget = saved(target, at, { lines: [...(target.lines ?? []), ...copies] }, [
    eventOf('merged_in', actor, at, {
      from_order_id: source.id,
      line_count: copies.length,
      automatic: true,
    }),
  ]);
  return { source: movedSource, target: movedTarget };
}

/** The bill still open that a folded-away bill went into, following the chain; null when none. */
/**
 * The bills a folded-away bill went through, ending with the one still open (the chain's last);
 * null when the chain ends on no open bill.
 */
async function chainToOpen(deps: JoinDeps, source: Order): Promise<Order[] | null> {
  const seen = new Set([source.id]);
  const chain: Order[] = [];
  let next = source.merged_into_order_id ?? null;
  for (let step = 0; next !== null && step < MAX_CHAIN; step += 1) {
    if (seen.has(next)) return null;
    seen.add(next);
    const order = await deps.read(next);
    if (order === null) return null;
    chain.push(order);
    if (order.status === 'open') return chain;
    if (order.status !== 'cancelled') return null;
    next = order.merged_into_order_id ?? null;
  }
  return null;
}

/**
 * #1431: whether a fold with ids made from the bills already put dish `origin` on the open bill
 * (the chain's last) and it still charges it, or on a bill folded on since that moved it on (a
 * copy still live on a cancelled bill is stranded itself, and one taken off a bill holds nothing).
 */
async function foldedOnto(chain: readonly Order[], origin: string): Promise<boolean> {
  for (const [index, bill] of chain.entries()) {
    const copyId = await stableId('line', origin, bill.id);
    if (index === chain.length - 1) return stillHolds(bill, copyId);
    // Moved on: the copy, or what a partial void left of it, went with a fold of this bill.
    if (dishLines(bill, copyId).some((line) => line.void?.reason_code === 'merged')) return true;
  }
  return false;
}

/**
 * Moves this device's stranded dishes (see the top) to the bill they belong on. Returns the ids
 * of the open bills that took dishes, none when nothing was stranded.
 */
export async function rescueStranded(deps: JoinDeps): Promise<string[]> {
  const since = new Date(deps.clock() - LOOK_BACK_MS).toISOString();
  const rows = await deps.db.query(
    `SELECT id FROM pos_order
      WHERE status = 'cancelled'
        AND json_extract(doc, '$.merged_into_order_id') IS NOT NULL
        AND json_extract(doc, '$.cancelled_at') >= ?
        AND EXISTS (
          SELECT 1 FROM json_each(pos_order.doc, '$.lines') AS line
          WHERE json_extract(line.value, '$.void') IS NULL
            AND json_extract(line.value, '$.superseded_by') IS NULL
            AND json_extract(line.value, '$.device_id') = ?)`,
    [since, deps.who.deviceId],
  );
  const stays: string[] = [];
  let step = 0;
  const now = deps.clock();
  for (const row of rows) {
    const sourceId = String(row.id);
    await deps.settle(sourceId);
    const source = await deps.read(sourceId);
    if (source === null) continue;
    const stranded = strandedDishes(source, deps.who.deviceId);
    if (stranded.length === 0) continue;
    const chain = await chainToOpen(deps, source);
    const target = chain?.at(-1);
    if (chain === null || target === undefined) continue;
    // #1431: a stranded dish that is a fold's copy (id made from the two bills) goes on with the
    // id that fold gives its dish on the open bill. When another tablet's tap already folded the
    // dish's first bill onto a bill of the chain (the open one, or one folded on since), the dish
    // is there: it is not copied again, and a copy that reaches the server second is added by id
    // once. When the open bill has that id on a copy someone took off, the move's copy gets an id
    // made from the stranded copy and the open bill: a line id is never used twice.
    const held = new Set((target.lines ?? []).map((line) => line.id));
    const copyIds: Record<string, string> = {};
    const moving: OrderLine[] = [];
    for (const line of stranded) {
      const origin = await foldOrigin(deps.read, source, line);
      if (origin !== null && (await foldedOnto(chain, origin))) continue;
      if (origin !== null) {
        const copyId = await stableId('line', origin, target.id);
        copyIds[line.id] = held.has(copyId) ? await stableId('line', line.id, target.id) : copyId;
      }
      moving.push(line);
    }
    if (moving.length === 0) continue;
    // Each move is a millisecond-spaced step of its own: a clock only moves forward.
    const moved = moveStranded(
      source,
      target,
      moving,
      { ...deps.who, now: now + step * 10 },
      copyIds,
    );
    step += 1;
    // One write per source: a second source of the same target reads the target with the first's dishes.
    await deps.db.batch([
      ...deps.save(moved.source, now),
      ...deps.save(moved.target, now),
      {
        sql: `UPDATE order_pending SET queued_at = (
                SELECT MIN(queued_at) FROM order_pending WHERE order_id IN (?, ?)
              ) WHERE order_id IN (?, ?)`,
        params: [source.id, target.id, source.id, target.id],
      },
    ]);
    if (!stays.includes(target.id)) stays.push(target.id);
  }
  return stays;
}
