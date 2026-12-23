import type { Order, OrderLine } from '@tamal/api-client';
import { type CopyOf, copiesOf } from './copyOf';
import { liveLineIds } from './orderDocs';
import { standing } from './transferDocs';

export { type CopyOf, copiesOf } from './copyOf';

/**
 * #1431, #1440 (proposed, recommended default): what a fold of one bill into another writes has
 * ids made from facts every tablet reads the same, so any number of tablets that fold, in any
 * order, write one copy of each dish on a bill, which the server adds by id once.
 *
 * Every dish has an origin: the line it was first rung as. A copy a fold makes of a dish on bill
 * T has the id made from the version it copies and T; the copy of the dish as first rung has the
 * id made from the dish and T (`stableId('line', dish, T)`), whichever bills it went through on
 * the way. A changed version goes with the copies of its earlier versions, each naming the one
 * before it in `replaces_line_id` (`copyPlan`), so every version of the dish on T is one family,
 * the newest counts, and it counts once (contract 5.1 rule 10: a line beats the one it names, and
 * a family whose first line the bill does not hold is still one family). Each copy's dish and
 * version travel in its fold's `merged_in` event (`data.copy_of`, a list of `{copy, dish,
 * line, at}`), so a later fold knows them without the bills the dish came from (a tablet drops a
 * cancelled bill once its dishes moved).
 *
 * #1444 (proposed, recommended default): a fold carries a person's take-off too. A line taken
 * off on the source goes over as its copy, taken off and unsent (no kitchen void, no PIN); when
 * the target already holds that copy (another tablet's fold of the same dish), the void is
 * written on it. Either way the dish is off on the bill that stays, whatever the joining tablet
 * had pulled, and the server takes the void as the one the person made (`carried_voids.py`).
 */

/** A fixed id for what a join of `source` into `target` writes: the same on every tablet. */
export async function stableId(...parts: string[]): Promise<string> {
  const bytes = new TextEncoder().encode(`tamal-join:${parts.join(':')}`);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).slice(0, 16);
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x50; // version 5 (named)
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80; // variant
  const hex = [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The copy a fold writes of one line: its id, the family it joins, and what it carries. */
export interface CopySpec extends CopyOf {
  id: string;
  /** When the version was born (#1445): its own `created_at`, or its own birth as a copy. */
  at: string;
  /** The copy of the version this one changed (or of the dish's first line); null for none. */
  replaces: string | null;
  /**
   * A version taken off on the source (#1444: the dish itself too, or what a partial void took):
   * its copy goes taken off too, unsent (`carriedVoid`), and a copy the target holds is taken
   * off there.
   */
  voided: boolean;
  /** The line of the source this copy goes over with (itself, or the version it led to). */
  head: string;
}

/**
 * #1444: the lines a fold of `source` carries over: the ones that stand, and the ones a person
 * took off (whole, or the part a partial void took), so the copy of the same version that
 * another fold put on the target goes off there too, whatever that tablet had pulled.
 */
export const carriedLines = (source: Order): OrderLine[] => [
  ...standing(source),
  ...(source.lines ?? []).filter((line) => line.void != null),
];

/**
 * The line `lineId` changed on `bill`: the one it names in `replaces_line_id`, or for the rest of
 * a partial void (#1302, which names none) the line the void took part of. Undefined for none.
 */
function before(bill: Order, line: OrderLine): string | undefined {
  if (line.replaces_line_id != null) return line.replaces_line_id;
  const voided = (bill.lines ?? []).find(
    (each) => each.void != null && each.id !== line.id && liveLineIds(bill, [each.id]).has(line.id),
  );
  return voided?.id;
}

/** The dish and version of `line` on `bill` (see the top). */
export function originOf(bill: Order, line: OrderLine, copies = copiesOf(bill)): CopyOf {
  const carried = copies.get(line.id);
  if (carried !== undefined) return carried;
  const byId = new Map((bill.lines ?? []).map((each) => [each.id, each]));
  const seen = new Set([line.id]);
  let at: string = line.id;
  for (let next = before(bill, line); next !== undefined && !seen.has(next);) {
    seen.add(next);
    at = next;
    const known = copies.get(next);
    if (known !== undefined) return { dish: known.dish, line: line.id };
    const earlier = byId.get(next);
    next = earlier === undefined ? undefined : before(bill, earlier);
  }
  return { dish: at, line: line.id };
}

/**
 * The copies a fold of `lines` of `source` (its standing ones by default) writes on `target`, by
 * source line id. Each line goes with every earlier version of its dish on `source` (the lines it
 * replaced, oldest first), each copy naming the copy of the version before it, so the versions
 * chain on `target` as on `source` and the newest counts whatever the fold's clock (a copy of
 * a version taken off on `source` goes taken off, `voided`). A chain's first copy names the
 * dish's first copy when it is not the dish as first rung (the rest of a partial void).
 */
export async function copyPlan(
  source: Order,
  target: Order,
  lines: readonly OrderLine[] = carriedLines(source),
): Promise<Record<string, CopySpec>> {
  const copies = copiesOf(source);
  const byId = new Map((source.lines ?? []).map((line) => [line.id, line]));
  const plan: Record<string, CopySpec> = {};
  for (const line of lines) {
    const chain = [line];
    for (let at = byId.get(line.replaces_line_id ?? ''); at !== undefined;) {
      if (chain.includes(at)) break;
      chain.unshift(at);
      at = byId.get(at.replaces_line_id ?? '');
    }
    const { dish } = originOf(source, line, copies);
    let previous: string | null = null;
    for (const each of chain) {
      const carried = copies.get(each.id);
      const version = carried?.line ?? each.id;
      const id = await stableId('line', version, target.id);
      const first = version === dish ? null : await stableId('line', dish, target.id);
      plan[each.id] ??= {
        dish,
        line: version,
        id,
        at: carried?.at ?? each.created_at,
        replaces: previous ?? first,
        voided: each.void != null,
        head: line.id,
      };
      previous = id;
    }
  }
  return plan;
}
