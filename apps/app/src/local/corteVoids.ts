import type { Centavos, Order, OrderLine } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import { CLOCK_SKEW_MS, copiesIn } from './copyOf';
import { copyKey, foldedAt } from './foldCopies';
import { voidedGross, voidedQty } from './orderDocs';

/**
 * The voids a corte counts, and the carried take-offs it counts once, as the server has them
 * (`tamal_pos_core.corte_voids`; contract 03 section 5.2). Pure functions of the documents.
 *
 * #1539 item 8 (proposed, recommended default): a join (#1444), or the tablet that rang a dish
 * after a fold raced its take-off (#1447), writes a person's take-off again on the fold's copy on
 * the bill that stays. That is one dish taken off, so the corte leaves the carry out when it ties
 * it, from the documents alone, to the take-off it carries: the carry X is a sent line voided with
 * no PIN at the instant and by the person of a `merged_in` event of its bill A naming S, S folded
 * into A at that instant (`foldedAt`), X named as the copy of a version V in A's `copy_of`; the
 * take-off L is a line of S of the same dish, sent at X's instant, voided by a person (no fold's
 * `merged` move, no carry itself) before the carry (or up to the clock tolerance after), for the
 * same units, and V: a fold copy of V on S, or V rung on S and copied by a fold of S into A that L
 * was taken off before (up to the tolerance). Each take-off backs one carry, by the carries' void
 * instant then id. Anything else counts: a void counted twice beats a cooked dish hidden.
 */

const ms = (iso: string): number => Date.parse(iso);
const markKey = (at: string, by: string): string => `${ms(at)}|${by}`;
const byInstantThenId = (a: [number, string], b: [number, string]): number =>
  a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);

type Marks = ReadonlyMap<string, ReadonlySet<string>>;

/** The bills each `merged_in` event of `order` names, by its instant and its person. */
function marksOf(order: Order): Marks {
  const found = new Map<string, Set<string>>();
  for (const e of order.events ?? []) {
    const from: unknown = e.data?.from_order_id;
    if (e.kind !== 'merged_in' || typeof from !== 'string' || from === '') continue;
    const key = markKey(e.at, e.by);
    found.set(key, (found.get(key) ?? new Set()).add(from));
  }
  return found;
}

/** The bills a sent line's void may carry a take-off from; empty when it is no carry. */
function carriedFrom(line: OrderLine, marks: Marks): ReadonlySet<string> {
  const v = line.void;
  if (v == null || line.sent_at == null || v.authorized_by != null) return new Set();
  return marks.get(markKey(v.at, v.by)) ?? new Set();
}

interface TakeOff {
  line: OrderLine;
  units: number;
}

class Corte {
  readonly docs: Map<string, Order>;
  readonly marks = new Map<string, Marks>();
  private readonly versionsOf = new Map<string, Map<string, string>>();
  private readonly offsOf = new Map<string, TakeOff[]>();
  private readonly racedOf = new Map<string, Map<string, number>>();
  private readonly foldedOf = new Map<string, Set<number>>();

  constructor(orders: readonly Order[]) {
    this.docs = new Map(orders.map((o) => [o.id, o]));
    for (const o of this.docs.values()) this.marks.set(o.id, marksOf(o));
  }

  versions(order: Order): Map<string, string> {
    let found = this.versionsOf.get(order.id);
    if (found === undefined) {
      found = new Map([...copiesIn(order.events ?? [])].map(([copy, of]) => [copy, of.line]));
      this.versionsOf.set(order.id, found);
    }
    return found;
  }

  /** `source`'s sent lines a person took off (no fold's move, no carry), the earliest first. */
  takeOffs(source: Order): TakeOff[] {
    let found = this.offsOf.get(source.id);
    if (found === undefined) {
      const marks = this.marks.get(source.id) ?? new Map();
      found = (source.lines ?? [])
        .filter(
          (x) =>
            x.void != null &&
            x.sent_at != null &&
            x.void.reason_code !== 'merged' &&
            carriedFrom(x, marks).size === 0,
        )
        .sort((a, b) => byInstantThenId([ms(a.void?.at ?? ''), a.id], [ms(b.void?.at ?? ''), b.id]))
        .map((line) => ({ line, units: Number(voidedQty(source, line)) }));
      this.offsOf.set(source.id, found);
    }
    return found;
  }

  folded(source: Order, target: Order): Set<number> {
    const key = `${source.id}|${target.id}`;
    let found = this.foldedOf.get(key);
    if (found === undefined) {
      found = foldedAt(source, target);
      this.foldedOf.set(key, found);
    }
    return found;
  }

  /** The copies `target`'s `merged_in` events from `source` name at an instant `source` was
   * folded into `target`, each with the latest such instant (#1447). */
  raced(target: Order, source: Order): Map<string, number> {
    const key = `${target.id}|${source.id}`;
    let found = this.racedOf.get(key);
    if (found === undefined) {
      found = new Map();
      const folded = this.folded(source, target);
      for (const e of target.events ?? []) {
        const at = ms(e.at);
        if (e.kind !== 'merged_in' || e.data?.from_order_id !== source.id || !folded.has(at)) {
          continue;
        }
        for (const copy of copiesIn([e]).keys()) {
          found.set(copy, Math.max(found.get(copy) ?? at, at));
        }
      }
      this.racedOf.set(key, found);
    }
    return found;
  }

  /** `line` of `source` is `version`: a fold copy of it there, or the version itself, rung on
   * `source` and taken off before (up to the tolerance after) the fold that made `carry` on `on`. */
  backs(line: OrderLine, version: string, source: Order, carry: string, on: Order): boolean {
    if (line.id !== version) return this.versions(source).get(line.id) === version;
    const fold = this.raced(on, source).get(carry);
    return fold !== undefined && line.void != null && ms(line.void.at) < fold + CLOCK_SKEW_MS;
  }
}

/** The ids of the carried voids among `orders` the corte leaves out (see above). */
export function carriedOnce(orders: readonly Order[]): Set<string> {
  const corte = new Corte(orders);
  const carries = [...corte.docs.values()]
    .flatMap((order) =>
      (order.lines ?? []).map((line) => ({
        order,
        line,
        sources: carriedFrom(line, corte.marks.get(order.id) ?? new Map()),
      })),
    )
    .filter((c) => c.sources.size > 0)
    .sort((a, b) =>
      byInstantThenId(
        [ms(a.line.void?.at ?? ''), a.line.id],
        [ms(b.line.void?.at ?? ''), b.line.id],
      ),
    );
  const used = new Set<string>();
  const found = new Set<string>();
  for (const { order, line: carry, sources } of carries) {
    const version = corte.versions(order).get(carry.id);
    if (version === undefined || carry.void == null) continue;
    const at = ms(carry.void.at);
    const units = Number(voidedQty(order, carry));
    const key = copyKey(carry);
    for (const sourceId of [...sources].sort()) {
      const source = corte.docs.get(sourceId);
      if (source === undefined || sourceId === order.id || !corte.folded(source, order).has(at)) {
        continue;
      }
      const taken = corte
        .takeOffs(source)
        .find(
          ({ line: x, units: qty }) =>
            !used.has(x.id) &&
            x.void != null &&
            ms(x.void.at) < at + CLOCK_SKEW_MS &&
            x.sent_at != null &&
            carry.sent_at != null &&
            ms(x.sent_at) === ms(carry.sent_at) &&
            copyKey(x) === key &&
            qty === units &&
            corte.backs(x, version, source, carry.id, order),
        );
      if (taken !== undefined) {
        used.add(taken.line.id);
        found.add(carry.id);
        break;
      }
    }
  }
  return found;
}

/**
 * The lines among `orders` voided after a station received them, and the gross they took off, but
 * a carried take-off tied to the take-off it carries on a bill among `orders` or `known` (the other
 * documents the tablet holds: a take-off sold in another shift counts there). #1309: a void of
 * some units took those units.
 */
export function kitchenVoids(
  orders: readonly Order[],
  known: readonly Order[] = [],
): { count: number; amount: Centavos } {
  const once = carriedOnce([...known, ...orders]);
  const voided = orders.flatMap((o) =>
    (o.lines ?? [])
      .filter((l) => l.void != null && l.sent_at != null && !once.has(l.id))
      .map((l) => voidedGross(o, l)),
  );
  return { count: voided.length, amount: cappedSum(voided) };
}
