import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { counts } from '@tamal/money';
import { ALLERGENS } from './allergyDocs';
import { carriedTableAllergy } from './tableAllergyDocs';
import { type Actor, eventOf, instantOf, PosError, placeNewDish, saved, uuidv7 } from './orderDocs';
import { copyPlan, type CopySpec } from './foldIds';
import { carriedVoid, copyOfData, copyState, racedTakeOffs } from './foldCopies';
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
 *
 * #1447 (proposed, recommended default): the same tablet carries on a take-off of a dish it rang
 * that raced the fold (a person took it off on the bill while another tablet, which still saw it
 * live, folded the bill away): see `carryRaced`.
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
  plan: Readonly<Record<string, CopySpec>> = {},
): { source: Order; target: Order } {
  if (target.status !== 'open') {
    throw new PosError('order_not_open', 'only an open order can take the dishes');
  }
  if (target.checks.every((check) => check.in_split === false)) {
    throw new PosError('not_found', 'the order has no check to join into');
  }
  const at = instantOf(actor.now);
  const ids = new Set(lines.map((line) => line.id));
  // #1440: each dish goes with its earlier versions (`copyPlan`), but no copy the target holds.
  const held = new Set((target.lines ?? []).map((line) => line.id));
  const byId = new Map((source.lines ?? []).map((line) => [line.id, line]));
  const copied = [
    ...Object.entries(plan).flatMap(([lineId, spec]) => {
      const line = byId.get(lineId);
      if (line === undefined || !ids.has(spec.head) || held.has(spec.id)) return [];
      held.add(spec.id);
      return [line];
    }),
    ...lines.filter((line) => plan[line.id] === undefined),
  ];
  const copies: OrderLine[] = copied.map((line) => ({
    ...line,
    id: plan[line.id]?.id ?? uuidv7(actor.now),
    // #1289, #1369: placed as a new dish is: its seat's check, else the first unpaid check.
    ...placeNewDish(target, line.seat),
    // #1618: its shares name the folded bill's checks; it goes as a new dish goes, unshared.
    share_check_ids: [],
    created_at: at,
    created_by: actor.by,
    device_id: actor.deviceId,
    price_approval: null,
    // #1440: a copy of a changed version names the copy of the version before it.
    replaces_line_id: plan[line.id]?.replaces ?? null,
    superseded_by: null,
    // #1444: a version taken off goes taken off and unsent: no kitchen void, no PIN.
    ...copyState(line, plan[line.id], actor.by, at),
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
      ...copyOfData(copied.flatMap((line) => plan[line.id] ?? [])),
    }),
  ]);
  return { source: movedSource, target: movedTarget };
}

/**
 * The bills a folded-away bill went through, ending with the one still open (the chain's last);
 * null when the chain ends on no open bill.
 */
async function chainToOpen(read: JoinDeps['read'], source: Order): Promise<Order[] | null> {
  const seen = new Set([source.id]);
  const chain: Order[] = [];
  let next = source.merged_into_order_id ?? null;
  for (let step = 0; next !== null && step < MAX_CHAIN; step += 1) {
    if (seen.has(next)) return null;
    seen.add(next);
    const order = await read(next);
    if (order === null) return null;
    chain.push(order);
    if (order.status === 'open') return chain;
    if (order.status !== 'cancelled') return null;
    next = order.merged_into_order_id ?? null;
  }
  return null;
}

interface Moved {
  source: Order;
  target: Order;
}

async function moveOn(
  source: Order,
  target: Order,
  stranded: readonly OrderLine[],
  actor: Actor,
): Promise<Moved | null> {
  if (stranded.length === 0) return null;
  // #1440: a stranded dish goes on with the id any fold gives that dish (or its version) on the
  // open bill (`copyPlan`), so it reaches that bill once whichever tablet's write the server gets
  // first. When the open bill already holds that copy (another tablet's fold), it is there, as it
  // is: not copied again (a copy someone took off stays off).
  const held = new Set((target.lines ?? []).map((line) => line.id));
  const plan = await copyPlan(source, target, stranded);
  const moving = stranded.filter((line) => !held.has(plan[line.id]?.id ?? ''));
  if (moving.length === 0) return null;
  return moveStranded(source, target, moving, actor, await copyPlan(source, target, moving));
}

/** A person's take-off (not a fold's move) of a dish `deviceId` rang stands on `source`. */
const takenOffHere = (source: Order, deviceId: string): boolean =>
  (source.lines ?? []).some(
    (line) =>
      line.void != null && line.void.reason_code !== 'merged' && line.device_id === deviceId,
  );

/**
 * #1447 (proposed, recommended default): carries on the take-offs that raced the fold of
 * `sourceId` straight into the open bill of `moved` (`foldCopies.ts` `racedTakeOffs`), as a join
 * carries one (#1444): each copy's void by the person on this tablet, at one instant with a
 * `merged_out` mark on the folded bill and a `merged_in` mark on the open bill (the rescue's own
 * when it moved dishes at that instant, else a pair that moves nothing, `carried_take_offs`).
 * Null when nothing is carried.
 */
function carryRaced(sourceId: string, moved: Moved, actor: Actor): Moved | null {
  const raced = racedTakeOffs(moved.source, moved.target, actor.deviceId);
  if (raced.size === 0) return null;
  const at = instantOf(actor.now);
  const marked = (moved.target.events ?? []).some(
    (e) =>
      e.kind === 'merged_in' &&
      e.at === at &&
      e.by === actor.by &&
      e.data?.from_order_id === sourceId,
  );
  const lines = (moved.target.lines ?? []).map((line) => {
    const taken = raced.get(line.id);
    return taken === undefined ? line : { ...line, void: carriedVoid(taken, actor.by, at) };
  });
  const into = { into_order_id: moved.target.id, automatic: true };
  const from = { from_order_id: sourceId, line_count: 0, automatic: true };
  return {
    source: marked
      ? moved.source
      : saved(moved.source, at, {}, [eventOf('merged_out', actor, at, into)]),
    target: saved(
      moved.target,
      at,
      { lines },
      marked ? [] : [eventOf('merged_in', actor, at, { ...from, carried_take_offs: raced.size })],
    ),
  };
}

/**
 * The move of `actor`'s dishes stranded on the cancelled `source` to the open bill its chain of
 * folds ends on (see the top), and the take-offs of the dishes it rang that raced the fold of
 * `source` (#1447, only when that fold went straight into the open bill); null when nothing
 * moves.
 */
export async function rescueOne(
  read: JoinDeps['read'],
  source: Order,
  actor: Actor,
): Promise<Moved | null> {
  const stranded = strandedDishes(source, actor.deviceId);
  const carries = source.status === 'cancelled' && takenOffHere(source, actor.deviceId);
  const marks = strandedMarks(source, actor.deviceId);
  if (stranded.length === 0 && !carries && marks.length === 0) return null;
  const chain = await chainToOpen(read, source);
  const target = chain?.at(-1);
  if (chain === null || target === undefined) return null;
  const moved = await moveOn(source, target, stranded, actor);
  // TODO: #1539 carry a raced take-off through a chain of folds, or onto a second fold's copy.
  const carried =
    carries && chain.length === 1
      ? carryRaced(source.id, moved ?? { source, target }, actor)
      : null;
  return carryMarks(marks, carried ?? moved, source, target, actor);
}

/**
 * #1775 (review round 3): the table allergy marks `deviceId` wrote on a bill that was folded away
 * (the fold's tablet may not have had them yet, so it did not carry them). Only the tablet that
 * wrote a mark carries it, as with its dishes. Known allergens only: a code the reading leaves
 * out would read as missing on the open bill at every rescue and be written again each time.
 */
function strandedMarks(source: Order, deviceId: string): OrderEvent[] {
  if (source.status !== 'cancelled' || source.merged_into_order_id == null) return [];
  return (source.events ?? [])
    .filter((e) => e.kind === 'table_allergy' && e.device_id === deviceId)
    .map((e) => {
      const listed: unknown = e.data?.allergens;
      const codes = Array.isArray(listed) ? (listed as unknown[]) : [];
      return { ...e, data: { allergens: ALLERGENS.filter((a) => codes.includes(a)) } };
    });
}

/** Adds onto the open bill the marks of `marks` it does not say yet; `moved` as it was when none. */
function carryMarks(
  marks: readonly OrderEvent[],
  moved: Moved | null,
  source: Order,
  target: Order,
  actor: Actor,
): Moved | null {
  if (marks.length === 0) return moved;
  const base = moved ?? { source, target };
  const add = carriedTableAllergy({ events: [...marks] }, base.target);
  if (add.length === 0) return moved;
  const at = instantOf(actor.now);
  const events = add.map((mark) => ({
    ...eventOf('table_allergy', actor, at, { allergens: mark.allergens }),
    note: mark.note,
  }));
  return { source: base.source, target: saved(base.target, at, {}, events) };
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
        AND (EXISTS (
          SELECT 1 FROM json_each(pos_order.doc, '$.lines') AS line
          WHERE json_extract(line.value, '$.device_id') = ?
            AND ((json_extract(line.value, '$.void') IS NULL
                  AND json_extract(line.value, '$.superseded_by') IS NULL)
              -- #1447: a person's take-off that may have raced the fold
              OR (json_extract(line.value, '$.void') IS NOT NULL
                  AND json_extract(line.value, '$.void.reason_code') IS NOT 'merged')))
          -- #1775: a table allergy mark this tablet wrote, which the fold may not have carried
          OR EXISTS (
          SELECT 1 FROM json_each(pos_order.doc, '$.events') AS event
          WHERE json_extract(event.value, '$.kind') = 'table_allergy'
            AND json_extract(event.value, '$.device_id') = ?))`,
    [since, deps.who.deviceId, deps.who.deviceId],
  );
  const stays: string[] = [];
  let step = 0;
  const now = deps.clock();
  for (const row of rows) {
    const sourceId = String(row.id);
    await deps.settle(sourceId);
    const source = await deps.read(sourceId);
    if (source === null) continue;
    // Each move is a millisecond-spaced step of its own: a clock only moves forward.
    const moved = await rescueOne(deps.read, source, { ...deps.who, now: now + step * 10 });
    if (moved === null) continue;
    step += 1;
    // One write per source: a second source of the same target reads the target with the first's dishes.
    await deps.db.batch([
      ...deps.save(moved.source, now),
      ...deps.save(moved.target, now),
      {
        sql: `UPDATE order_pending SET queued_at = (
                SELECT MIN(queued_at) FROM order_pending WHERE order_id IN (?, ?)
              ) WHERE order_id IN (?, ?)`,
        params: [source.id, moved.target.id, source.id, moved.target.id],
      },
    ]);
    if (!stays.includes(moved.target.id)) stays.push(moved.target.id);
  }
  return stays;
}
