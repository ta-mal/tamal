import type { Order, OrderEvent } from '@tamal/api-client';
import { isProven, type KitchenStaff, vouchedIds } from '../modules/pos/order/allergy';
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
 * remake that counts replaces (not one the server marked `unproven`, unless vouched). Nothing is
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
  /** The screens' own: the remakes that replace each dish's first ticket or each remake, by id. */
  by: Map<string, OrderEvent[]>;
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

/** Following the pointers from `start`'s target comes back to `start` (a modified tablet). */
function loopsBack(start: string, targets: ReadonlyMap<string, Target>): boolean {
  const seen = new Set<string>();
  let step = targets.get(start);
  while (step != null && 'remake' in step && !seen.has(step.remake)) {
    if (step.remake === start) return true;
    seen.add(step.remake);
    step = targets.get(step.remake);
  }
  return false;
}

/** What the remakes of `order` replace, as every screen and the server read it. */
export function replacementsOf(order: Order, kitchen: KitchenStaff): Replacements {
  const remakes = remakesOf(order);
  const targets = targetsOf(remakes);
  const vouched = vouchedIds(order);
  const readyLines = readyLineIds(order, kitchen);
  const readyRemakes = readyRemakeIds(order, kitchen);
  const found: Replacements = {
    firstTickets: new Set(),
    remakes: new Set(),
    replacing: new Set(),
    by: new Map(),
  };
  for (const [id, { event, lineId }] of remakes) {
    const target = targets.get(id) ?? null;
    if (target === null || !isProven(event, vouched) || loopsBack(id, targets)) continue;
    let replaced: string;
    if ('first' in target) {
      if (readyLines.has(lineId)) continue;
      found.firstTickets.add(lineId);
      replaced = lineId;
    } else {
      if (readyRemakes.has(target.remake)) continue;
      found.remakes.add(target.remake);
      replaced = target.remake;
    }
    found.replacing.add(id);
    found.by.set(replaced, [...(found.by.get(replaced) ?? []), event]);
  }
  return found;
}

/**
 * What a new remake of `lineId` names in `data.replaces`: the newest REHACER of the dish this
 * tablet holds that no other remake replaces (null: none, so it replaces the dish's first
 * ticket). It names it whether or not that REHACER was marked Listo: the rule above decides.
 */
export function replacesFor(order: Order, lineId: string): string | null {
  const remakes = remakesOf(order);
  const targets = targetsOf(remakes);
  const pointedAt = new Set<string>();
  for (const [id, target] of targets) {
    if (target !== null && 'remake' in target && !loopsBack(id, targets)) {
      pointedAt.add(target.remake);
    }
  }
  const heads = [...remakes.values()]
    .filter((each) => each.lineId === lineId && !pointedAt.has(each.event.id))
    .map((each) => each.event)
    .filter((event) => CANONICAL.test(event.id))
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  return heads.at(-1)?.id ?? null;
}
