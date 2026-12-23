import type { Order, OrderLine } from '@tamal/api-client';
import { liveLineIds } from './orderDocs';
import { standing } from './transferDocs';

/**
 * #1431, #1440 (proposed, recommended default): what a fold of one bill into another writes has
 * ids made from facts every tablet reads the same, so any number of tablets that fold, in any
 * order, write one copy of each dish on a bill, which the server adds by id once.
 *
 * Every dish has an origin: the line it was first rung as. A copy a fold makes of a dish on bill
 * T has the id made from the version it copies and T; the copy of the dish as first rung has the
 * id made from the dish and T (`stableId('line', dish, T)`), whichever bills it went through on
 * the way. A copy of a changed version names that id in `replaces_line_id`, so every version of
 * the dish on T is one family and counts once (contract 5.1 rule 10: a family whose first line
 * the bill does not hold is still one family). Each copy's dish and version travel in its fold's
 * `merged_in` event (`data.copy_of`, a list of `{copy, dish, line}`), so a later fold knows them without the bills
 * the dish came from (a tablet drops a cancelled bill once its dishes moved).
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

/** A dish's origin (its first line) and the version (a line) a copy carries. */
export interface CopyOf {
  dish: string;
  line: string;
}

/** The copy a fold writes of one line: its id, the family it joins, and what it carries. */
export interface CopySpec extends CopyOf {
  id: string;
  /** The id of the dish's first copy on the bill, for a copy of a changed version; else null. */
  replaces: string | null;
}

const isId = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Every copy's dish and version the bill's `merged_in` events carry, by copy id. */
export function copiesOf(bill: Order): Map<string, CopyOf> {
  const found = new Map<string, CopyOf>();
  for (const event of bill.events ?? []) {
    const list: unknown = event.kind === 'merged_in' ? event.data?.copy_of : undefined;
    if (!Array.isArray(list)) continue;
    for (const value of list as unknown[]) {
      if (!isRecord(value)) continue;
      const { copy, dish, line } = value;
      if (isId(copy) && isId(dish) && isId(line) && !found.has(copy)) {
        found.set(copy, { dish, line });
      }
    }
  }
  return found;
}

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

/** The copies a fold of `lines` of `source` (its standing ones by default) writes on `target`. */
export async function copyPlan(
  source: Order,
  target: Order,
  lines: readonly OrderLine[] = standing(source),
): Promise<Record<string, CopySpec>> {
  const copies = copiesOf(source);
  const plan: Record<string, CopySpec> = {};
  for (const line of lines) {
    const origin = originOf(source, line, copies);
    plan[line.id] = {
      ...origin,
      id: await stableId('line', origin.line, target.id),
      replaces: origin.line === origin.dish ? null : await stableId('line', origin.dish, target.id),
    };
  }
  return plan;
}
