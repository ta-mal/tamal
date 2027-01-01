import type { Order, OrderEvent } from '@tamal/api-client';
import { isProven, type KitchenStaff, vouchedIds } from '../modules/pos/order/allergy';
import { partStationsOf } from './comboParts';
import { remadeLine } from './corteRemakes';
import { readyLineIds, readyRemakeIds } from './kitchenRecall';

/**
 * #1673 (proposed, recommended default, waiter loop r22, design addition to 08 section 5.6): a
 * "Rehacer" on a dish still open in Cocina replaces its ticket instead of adding a second one.
 *
 * A remake (`line_remade`, #1597) names its dish (`data.line_id`) and, when this tablet saw a
 * REHACER of that dish already, that earlier remake (`data.replaces`). It replaces its dish's first
 * ticket (no pointer) while no counted "Listo" names the dish, or the earlier remake it names (same
 * dish, not itself, no loop of pointers) while no counted "Listo" names it in `remake_ids`. Only a
 * remake that counts replaces (not one the server marked `unproven`, unless vouched). #1685: a dish
 * or REHACER that went to the table is finished like one marked Listo: a counted `served` names the
 * REHACER it served in `remake_ids`, and the first ticket of each dish in `line_ids` it names no
 * remake of (a bar's drinks are served with no Listo). Nothing is
 * rewritten and nothing reads a clock: a "Listo" naming the dish was tapped on a Cocina that had
 * not seen the remake, so the dish was cooked first and the remake is a dish of its own. The
 * server's twin is `tamal_pos_core.remake_replaces`, held to this by
 * `packages/pos-core/tests/vectors/remake_replaces.json`.
 */

/** An id in its canonical spelling (lowercase, hyphens), as the server compares it. */
const CANONICAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface Replacements {
  /** The dishes (line ids) whose first ticket a remake replaced: struck, not to be cooked. */
  firstTickets: Set<string>;
  /** The remakes (event ids) a later remake replaced: their REHACER is struck too. */
  remakes: Set<string>;
  /** The remakes that replace a ticket: their REHACER says "REEMPLAZA al anterior". */
  replacing: Set<string>;
  /**
   * The dishes of `firstTickets` whose every REHACER still standing was marked Listo: ready, as
   * the floor's tile reads it (their first ticket's "Listo" never names them).
   */
  ready: Set<string>;
  /**
   * #1685: for each dish of `firstTickets`, its REHACERs still standing (not replaced themselves):
   * what a "Lista para servir" of that dish names in its `served` event's `remake_ids`.
   */
  standing: Map<string, string[]>;
  /** The screens' own: the remakes that replace each dish's first ticket or each remake, by id. */
  by: Map<string, OrderEvent[]>;
}

/** The ids a list names, each only in its canonical spelling; anything else is skipped. */
function canonicalIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((id): id is string => typeof id === 'string' && CANONICAL.test(id));
}

/**
 * #1685: what counted `served` events finished, as a counted "Listo" does: the dishes whose first
 * ticket went to the table, and the remakes whose REHACER did. A dish named in `line_ids` counts as
 * its first ticket served only when the event names no remake of that dish in `remake_ids`, so
 * serving a REHACER never brings back the ticket it replaced.
 */
function servedOf(
  order: Order,
  remakes: ReturnType<typeof remakesOf>,
  vouched: ReturnType<typeof vouchedIds>,
): { lines: Set<string>; remakes: Set<string> } {
  const found = { lines: new Set<string>(), remakes: new Set<string>() };
  for (const event of order.events ?? []) {
    if (event.kind !== 'served' || !isProven(event, vouched)) continue;
    const named = canonicalIds(event.data?.remake_ids);
    const ofRemakes = new Set<string>();
    for (const id of named) {
      found.remakes.add(id);
      const lineId = remakes.get(id)?.lineId;
      if (lineId !== undefined) ofRemakes.add(lineId);
    }
    for (const id of canonicalIds(event.data?.line_ids)) {
      if (!ofRemakes.has(id)) found.lines.add(id);
    }
  }
  return found;
}

/**
 * #1605: the remakes whose REHACER went to the table: named in `remake_ids` by a counted `served`
 * (the floor's tile is done with them, as with a served dish).
 */
export function servedRemakeIds(order: Order): Set<string> {
  return servedOf(order, remakesOf(order), vouchedIds(order)).remakes;
}

/** A remake's target: its dish's first ticket, an earlier remake's id, or nothing valid. */
type Target = { first: true } | { remake: string } | null;

/** The order's remakes of a sent dish, by id, with the dish each one names. */
function remakesOf(order: Order): Map<string, { event: OrderEvent; lineId: string }> {
  const found = new Map<string, { event: OrderEvent; lineId: string }>();
  for (const event of order.events ?? []) {
    const line = remadeLine(order, event);
    if (line?.sent_at == null) continue;
    found.set(event.id, { event, lineId: line.id });
  }
  return found;
}

function targetsOf(remakes: ReturnType<typeof remakesOf>): Map<string, Target> {
  const targets = new Map<string, Target>();
  for (const [id, { event, lineId }] of remakes) {
    const named: unknown = event.data?.replaces;
    if (named === undefined || named === null) {
      targets.set(id, { first: true });
      continue;
    }
    const pointer = typeof named === 'string' && CANONICAL.test(named) ? named : null;
    const other = pointer === null ? undefined : remakes.get(pointer);
    const valid = pointer !== null && other?.lineId === lineId && pointer !== id;
    targets.set(id, valid ? { remake: pointer } : null);
  }
  return targets;
}

/**
 * The remakes on a loop of pointers (a modified tablet): following the pointers from one comes
 * back to it. Each remake has at most one pointer, so one walk per remake, each visited once.
 */
function onLoops(targets: ReadonlyMap<string, Target>): Set<string> {
  const done = new Set<string>();
  const loops = new Set<string>();
  for (const start of targets.keys()) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let step: string | null = start;
    while (step !== null && !done.has(step) && !onPath.has(step)) {
      path.push(step);
      onPath.add(step);
      const next: Target | undefined = targets.get(step);
      step = next != null && 'remake' in next ? next.remake : null;
    }
    if (step !== null && onPath.has(step)) {
      for (const id of path.slice(path.indexOf(step))) loops.add(id);
    }
    for (const id of path) done.add(id);
  }
  return loops;
}

/**
 * What the remakes of `order` replace, as every screen and the server read it. `shows` (the
 * screens' guard, `replacementsAt`): whether the `remake` replacing `replaced` (a dish's line id
 * when `first`, else a remake's id) shows where `replaced` does; one that does not replaces nothing.
 */
export function replacementsOf(
  order: Order,
  kitchen: KitchenStaff,
  shows?: (replaced: string, remake: OrderEvent, first: boolean) => boolean,
): Replacements {
  const remakes = remakesOf(order);
  const targets = targetsOf(remakes);
  const loops = onLoops(targets);
  const vouched = vouchedIds(order);
  const lines = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
  const readyLines = readyLineIds(order, kitchen);
  const readyRemakes = readyRemakeIds(order, kitchen);
  // #1685: a dish or REHACER that went to the table is done, Listo or not (a bar's drinks).
  const served = servedOf(order, remakes, vouched);
  const doneLines = new Set([...readyLines, ...served.lines]);
  const doneRemakes = new Set([...readyRemakes, ...served.remakes]);
  const found: Replacements = {
    firstTickets: new Set(),
    remakes: new Set(),
    replacing: new Set(),
    ready: new Set(),
    standing: new Map(),
    by: new Map(),
  };
  for (const [id, { event, lineId }] of remakes) {
    const target = targets.get(id) ?? null;
    // TODO: #1681 a remake by someone the staff list shows without pos.sell replaces nothing.
    if (target === null || !isProven(event, vouched) || loops.has(id)) continue;
    // #1725: a remake of one part of a combo (the drink at Barra) replaces nothing: its REHACER is
    // a ticket of its own at that part's station, the safe side.
    // TODO: #1730: replace the open ticket of that part only.
    const line = lines.get(lineId);
    if (line !== undefined && partStationsOf(line).size > 0) continue;
    const first = 'first' in target;
    const replaced = first ? lineId : target.remake;
    if ((first ? doneLines : doneRemakes).has(replaced)) continue;
    if (shows !== undefined && !shows(replaced, event, first)) continue;
    (first ? found.firstTickets : found.remakes).add(replaced);
    found.replacing.add(id);
    const by = found.by.get(replaced);
    if (by === undefined) found.by.set(replaced, [event]);
    else by.push(event);
  }
  // A dish whose first ticket was replaced is ready once every REHACER of it still standing (not
  // replaced itself) was marked Listo: what the floor's tile reads for that dish.
  const standing = new Map<string, boolean>();
  for (const [id, { lineId }] of remakes) {
    if (!found.firstTickets.has(lineId) || found.remakes.has(id)) continue;
    standing.set(lineId, (standing.get(lineId) ?? true) && readyRemakes.has(id));
    found.standing.set(lineId, [...(found.standing.get(lineId) ?? []), id]);
  }
  for (const [lineId, ready] of standing) if (ready) found.ready.add(lineId);
  return found;
}

/**
 * What a new remake of `lineId` names in `data.replaces`: the newest REHACER of the dish this
 * tablet holds that counts and that no other remake that counts replaces (null: none, so it
 * replaces the dish's first ticket). It names it whether or not that REHACER was marked Listo: the
 * rule above decides.
 */
// TODO: #2008 a remake of a changed dish or a partial void's leftover replaces the first ticket of the line it continues.
export function replacesFor(order: Order, lineId: string): string | null {
  const remakes = remakesOf(order);
  const targets = targetsOf(remakes);
  const loops = onLoops(targets);
  const vouched = vouchedIds(order);
  const pointedAt = new Set<string>();
  for (const [id, target] of targets) {
    const event = remakes.get(id)?.event;
    // An unproven remake replaces nothing, so what it points at still stands.
    if (event === undefined || !isProven(event, vouched)) continue;
    if (target !== null && 'remake' in target && !loops.has(id)) pointedAt.add(target.remake);
  }
  const heads = [...remakes.values()]
    .filter((each) => each.lineId === lineId && !pointedAt.has(each.event.id))
    .map((each) => each.event)
    .filter((event) => CANONICAL.test(event.id) && isProven(event, vouched))
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  return heads.at(-1)?.id ?? null;
}
