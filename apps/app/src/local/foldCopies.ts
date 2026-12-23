import type { LineVoid, Order, OrderLine } from '@tamal/api-client';
import type { CopyOf, CopySpec } from './foldIds';

/**
 * What a fold writes for the copies it plans (`foldIds.ts` `copyPlan`), shared by the join
 * (`transferDocs.ts` `mergeOrders`) and the stranded-dish rescue (`foldRescue.ts`).
 */

/**
 * #1440, #1445: what a fold's `merged_in` event says of the copies it added (`data.copy_of`): a
 * list of `{copy, dish, line, at}`, ids only as values (the server masks text in keys, ids as
 * values never); nothing when it added no planned copy.
 */
export function copyOfData(added: readonly CopySpec[]): {
  copy_of?: ({ copy: string } & CopyOf)[];
} {
  if (added.length === 0) return {};
  return {
    copy_of: added.map((s) => ({ copy: s.id, dish: s.dish, line: s.line, at: s.at })),
  };
}

/**
 * #1440, #1444 (proposed, recommended default): the void a fold writes on a copy of a version a
 * person took off on its bill, at the fold's instant and by the person folding, with nobody's
 * PIN and the take-off's reason; not prepared (the waste, if any, was booked once, on the line
 * taken off). On a copy the fold adds it goes with no `sent_at`, so it is no kitchen void and
 * needs no PIN; on a copy the target already holds (another tablet's fold) the server takes it as
 * the take-off it carries (`carried_voids.py`).
 */
export function carriedVoid(line: OrderLine, by: string, at: string): LineVoid {
  return {
    at,
    by,
    authorized_by: null,
    reason_code: line.void?.reason_code ?? 'merged',
    note: null,
    was_prepared: false,
  };
}

/**
 * A void the corte counts: of a line a station received (contract 5.5), but not one a join
 * carried (#1444): by the joiner at a `merged_in` event's instant, with nobody's authorization.
 * The take-off it carries counts on its own bill (server `copy_of.carried_kitchen_void`).
 */
export function isKitchenVoid(order: Order, line: OrderLine): boolean {
  if (line.void == null || line.sent_at == null) return false;
  const { at, by, authorized_by } = line.void;
  if (authorized_by != null) return true;
  return !(order.events ?? []).some(
    (e) => e.kind === 'merged_in' && Date.parse(e.at) === Date.parse(at) && e.by === by,
  );
}

/** What a planned copy of `line` is taken off with, sent or not: unsent when it is off (#1444). */
export function copyState(
  line: OrderLine,
  spec: CopySpec | undefined,
  by: string,
  at: string,
): Partial<Pick<OrderLine, 'void' | 'sent_at' | 'round_id'>> {
  if (spec?.voided !== true) return { void: null };
  return { void: carriedVoid(line, by, at), sent_at: null, round_id: null };
}

/**
 * #1444: the target's lines with the take-offs of `plan` carried onto the copies it already
 * holds live (the void a fold of the same dish by another tablet would otherwise leave charged).
 */
export function withCarriedVoids(
  lines: readonly OrderLine[],
  plan: Readonly<Record<string, CopySpec>>,
  sourceLines: ReadonlyMap<string, OrderLine>,
  by: string,
  at: string,
): OrderLine[] {
  const off = new Map<string, OrderLine>();
  for (const [lineId, spec] of Object.entries(plan)) {
    const line = sourceLines.get(lineId);
    if (spec.voided && line !== undefined) off.set(spec.id, line);
  }
  return lines.map((each) => {
    const taken = off.get(each.id);
    return taken === undefined || each.void != null
      ? each
      : { ...each, void: carriedVoid(taken, by, at) };
  });
}
