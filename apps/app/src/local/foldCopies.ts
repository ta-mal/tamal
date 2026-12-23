import type { LineVoid, Order, OrderLine } from '@tamal/api-client';
import { CLOCK_SKEW_MS, copiesIn } from './copyOf';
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

/** What a copy has the same as its line: item, quantity, price, tax rate and options. */
function copyKey(line: OrderLine): string {
  const options = (line.modifiers ?? [])
    .map((m) => [m.group_id, m.option_id, m.price_delta ?? 0, m.qty ?? 1].join(':'))
    .sort();
  return [line.menu_item_id, Number(line.qty), line.price, Number(line.tax_rate), ...options].join(
    '|',
  );
}

/** `source`, a bill of `target`'s table, was merged into it with a `merged_out` event at `at`. */
function joinedAt(source: Order, target: Order, at: number): boolean {
  return (
    source.merged_into_order_id === target.id &&
    source.table_id != null &&
    source.table_id === target.table_id &&
    (source.events ?? []).some(
      (e) =>
        e.kind === 'merged_out' && Date.parse(e.at) === at && e.data?.into_order_id === target.id,
    )
  );
}

/**
 * A take-off made before a join at `at` (server `copy_of.before_join`): stamped before it, or up
 * to the clock tolerance after it (a faster tablet's clock), unless it is the join's own void of
 * a line it moves (at its instant, or with the reason a fold writes).
 */
function beforeJoin(take: LineVoid, at: number): boolean {
  const off = Date.parse(take.at);
  if (off < at) return true;
  return off < at + CLOCK_SKEW_MS && off !== at && take.reason_code !== 'merged';
}

/**
 * A void the corte counts: of a line a station received (contract 5.5), but not one a join
 * carried (#1444) of a take-off counted on its own bill (server `copy_of.CarriedInCorte`):
 * by the joiner at a `merged_in` event's instant, with nobody's authorization, on a bill not held
 * `permission_missing`, when `orders` holds the bill joined then, of this table, with the same
 * dish as a fold copy (its `copy_of` names the line with another version: a dish rung there backs
 * nothing) sent at the same instant and taken off before (`beforeJoin`). Anything else counts:
 * twice is better than hidden. The server
 * also ties the copy's id to the dish's version and to the fold behind it; the tablet's ids take
 * a hash it cannot make here at once, and its own documents name only copies it made.
 */
export function isKitchenVoid(
  order: Order,
  line: OrderLine,
  orders: ReadonlyMap<string, Order>,
): boolean {
  if (line.void == null || line.sent_at == null) return false;
  const { authorized_by, by } = line.void;
  const at = Date.parse(line.void.at);
  if (authorized_by != null || (order.flags ?? []).includes('permission_missing')) return true;
  const key = copyKey(line);
  const sent = Date.parse(line.sent_at);
  const carried = (order.events ?? []).some((e) => {
    if (e.kind !== 'merged_in' || Date.parse(e.at) !== at || e.by !== by) return false;
    const from: unknown = e.data?.from_order_id;
    const source = typeof from === 'string' ? orders.get(from) : undefined;
    if (source === undefined || !joinedAt(source, order, at)) return false;
    const copies = copiesIn(source.events ?? []);
    return (source.lines ?? []).some(
      (x) =>
        (copies.get(x.id)?.line ?? x.id) !== x.id &&
        x.void != null &&
        x.sent_at != null &&
        Date.parse(x.sent_at) === sent &&
        beforeJoin(x.void, at) &&
        copyKey(x) === key,
    );
  });
  return !carried;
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
