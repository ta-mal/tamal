import type { Centavos, Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import { CLOCK_SKEW_US, canonicalCopiesIn, instantUs } from './copyOf';
import { copyKey } from './foldCopies';
import { countsAsVoid, voidedGross, voidedQty } from './orderDocs';
import { stableIdSync } from './stableIdSync';

/**
 * The voids a corte counts, and the carried take-offs it counts once, as the server has them
 * (`tamal_pos_core.corte_voids`; contract 03 section 5.2). Pure functions of the documents.
 *
 * #1539 item 8 (proposed, recommended default): a join (#1444), or the tablet that rang a dish
 * after a fold raced its take-off (#1447), writes a person's take-off again on the fold's copy on
 * the bill that stays. That is one dish taken off, so the corte leaves the carry out when it ties
 * it, from the documents alone, to the take-off it carries: the carry X is a sent line voided with
 * no PIN at the instant and by the person of a `merged_in` event of its bill A naming S (at most
 * `MAX_MARK_SOURCES` bills at that mark), S folded into A at that instant (`foldedAt`), X named as
 * the copy of a version V in A's `copy_of`; the take-off L is a line of S of the same dish, sent at
 * X's instant, voided by a person (no fold's `merged` move, no carry itself) before the carry (or
 * up to the clock tolerance after), for the same units, and V: a fold copy of V on S, or V rung on
 * S and copied by a fold of S into A that L was taken off before (up to the tolerance). A copy is
 * a version's only under the id made from the version and its bill (#1565 item 2). #1565
 * (proposed, recommended default): L may also be a carry on S the corte tied to a take-off (a
 * join's carry of a carried void, #1539 item 3); a carry tied to a carry backs none. Each
 * take-off or tied carry backs one carry, by the carries' void instant then id, and a carry reads
 * only the lines of its key and version (#1565 item 1). Anything else counts: a void counted
 * twice beats a cooked dish hidden. An id an event names counts only in its canonical UUID form
 * (any case, read in lower case); instants to the microsecond, as exact integers, as the server
 * reads them.
 */

/** The most bills one mark may name for a carry at it to be tied (`MAX_MARK_SOURCES`). */
const MAX_MARK_SOURCES = 4;

const us = instantUs;
const CANONICAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * An id as the corte reads it on the server (`corte_voids._id`): a UUID in its canonical form,
 * any case, compared in lower case; anything else is no id and matches nothing.
 */
function idOf(value: string): string {
  return CANONICAL.test(value) ? value.toLowerCase() : `not-an-id:${value}`;
}
const markKey = (at: string, by: string): string => `${us(at)}|${idOf(by)}`;
const onceKey = (bill: Order, line: OrderLine): string => `${idOf(bill.id)}|${idOf(line.id)}`;
const isId = (value: unknown): value is string =>
  typeof value === 'string' && !idOf(value).startsWith('not-an-id:');

/**
 * The version each copy the `merged_in` events' `copy_of` name carries, by copy id, read as the
 * server reads it (`corte_voids._claims`): an entry whose copy, dish or line is no canonical id is
 * dropped, and the others read in lower case, before the entries of one copy are weighed.
 */
function claimsIn(events: readonly OrderEvent[]): Map<string, string> {
  return new Map([...canonicalCopiesIn(events)].map(([copy, of]) => [copy, of.line]));
}

/** The instants `source`, a bill of `target`'s table merged into it, was folded into it at (its
 * `merged_out` marks into it; server `copy_of.joins_into`). */
function foldedAt(source: Order, target: Order): Set<number> {
  const into = idOf(target.id);
  if (
    source.merged_into_order_id == null ||
    idOf(source.merged_into_order_id) !== into ||
    source.table_id == null ||
    source.table_id !== target.table_id
  ) {
    return new Set();
  }
  return new Set(
    (source.events ?? [])
      .filter((e) => e.kind === 'merged_out' && e.data?.into_order_id === target.id)
      .map((e) => us(e.at)),
  );
}
const byVoidThenId = (a: OrderLine, b: OrderLine): number => {
  const x = idOf(a.id);
  const y = idOf(b.id);
  return us(a.void?.at ?? '') - us(b.void?.at ?? '') || (x < y ? -1 : x > y ? 1 : 0);
};
/** `list` with `line` in its place by void instant then id, unless a line of its id is there: of
 * lines with one id only the first can back a carry (server `corte_voids._add`). */
function added(list: OrderLine[], line: OrderLine): OrderLine[] {
  const id = idOf(line.id);
  if (list.some((x) => idOf(x.id) === id)) return list;
  const at = list.findIndex((x) => byVoidThenId(line, x) < 0);
  if (at === -1) list.push(line);
  else list.splice(at, 0, line);
  return list;
}

type Marks = ReadonlyMap<string, ReadonlySet<string>>;
const NONE: ReadonlySet<string> = new Set();

/** The bills each `merged_in` event of `order` names, by its instant and its person. */
function marksOf(order: Order): Marks {
  const found = new Map<string, Set<string>>();
  for (const e of order.events ?? []) {
    const from: unknown = e.data?.from_order_id;
    if (e.kind !== 'merged_in' || typeof from !== 'string' || !isId(from)) continue;
    const key = markKey(e.at, e.by);
    found.set(key, (found.get(key) ?? new Set()).add(idOf(from)));
  }
  return found;
}

/** The bills a sent line's void may carry a take-off from; empty when it is no carry. */
function carriedFrom(line: OrderLine, marks: Marks): ReadonlySet<string> {
  const v = line.void;
  if (v == null || line.sent_at == null || v.authorized_by != null) return NONE;
  return marks.get(markKey(v.at, v.by)) ?? NONE;
}

/** What a take-off and its carry share: `sent_at`, the dish and the units taken. */
const offKey = (order: Order, line: OrderLine): string =>
  `${us(line.sent_at ?? '')}|${copyKey(line)}|${Number(voidedQty(order, line))}`;

/** A cache by key: `make` runs once per key. */
function cached<T>(cache: Map<string, T>, key: string, make: () => T): T {
  let found = cache.get(key);
  if (found === undefined) {
    found = make();
    cache.set(key, found);
  }
  return found;
}

/** The documents a corte reads, each bill's events and `copy_of` read once (exported only so a
 * test can count the take-offs a carry weighs, `backs`). */
export class Corte {
  readonly docs: Map<string, Order>;
  private readonly marksOf = new Map<string, Marks>();
  private readonly versionsOf = new Map<string, Map<string, string>>();
  private readonly backersOf = new Map<string, Map<string, OrderLine[]>>();
  private readonly racedOf = new Map<string, Map<string, number>>();
  private readonly foldedOf = new Map<string, Set<number>>();
  /** The carries `backers` holds (`bill|line`), each tied to a take-off. */
  readonly chained = new Set<string>();

  constructor(orders: readonly Order[]) {
    this.docs = new Map(orders.map((o) => [idOf(o.id), o]));
  }

  marks(order: Order): Marks {
    return cached(this.marksOf, idOf(order.id), () => marksOf(order));
  }

  /** The version each copy `order`'s `copy_of` names carries, by copy id, for the copies whose id
   * is made from that version and `order` (#1565 item 2, server `_Corte.versions`). */
  versions(order: Order): Map<string, string> {
    return cached(this.versionsOf, idOf(order.id), () => {
      const bill = idOf(order.id);
      const claims = [...claimsIn(order.events ?? [])];
      return new Map(claims.filter(([copy, line]) => copy === stableIdSync('line', line, bill)));
    });
  }

  /** The lines of `source` that may back a carry, by `key` (with the version each carries; a line
   * no copy names carries itself), the earliest first: its sent lines a person took off (no fold's
   * move, no carry), and the carries on it the corte tied to a take-off (`chain`). */
  backers(source: Order): Map<string, OrderLine[]> {
    return cached(this.backersOf, idOf(source.id), () => {
      const marks = this.marks(source);
      const versions = this.versions(source);
      const found = new Map<string, OrderLine[]>();
      const offs = (source.lines ?? [])
        .filter(
          (x) =>
            x.void != null &&
            x.sent_at != null &&
            x.void.reason_code !== 'merged' &&
            carriedFrom(x, marks).size === 0,
        )
        .sort(byVoidThenId);
      for (const line of offs) {
        const id = idOf(line.id);
        const key = `${offKey(source, line)}|${versions.get(id) ?? id}`;
        found.set(key, added(found.get(key) ?? [], line));
      }
      return found;
    });
  }

  /** #1565: `carry` on `order`, tied to a take-off, backs one carry of its own (a join's carry of
   * it onto another copy of the dish, #1539 item 3). */
  chain(order: Order, carry: OrderLine, key: string): void {
    const backers = this.backers(order);
    backers.set(key, added(backers.get(key) ?? [], carry));
    this.chained.add(`${idOf(order.id)}|${idOf(carry.id)}`);
  }

  folded(source: Order, target: Order): Set<number> {
    return cached(this.foldedOf, `${idOf(source.id)}|${idOf(target.id)}`, () =>
      foldedAt(source, target),
    );
  }

  /** The copies `target`'s `merged_in` events from `source` name at an instant `source` was
   * folded into `target`, each with the latest such instant (#1447). */
  raced(target: Order, source: Order): Map<string, number> {
    return cached(this.racedOf, `${idOf(target.id)}|${idOf(source.id)}`, () => {
      const found = new Map<string, number>();
      const folded = this.folded(source, target);
      for (const e of target.events ?? []) {
        const from: unknown = e.data?.from_order_id;
        const at = us(e.at);
        if (e.kind !== 'merged_in' || !isId(from)) continue;
        if (idOf(from) !== idOf(source.id) || !folded.has(at)) continue;
        for (const id of claimsIn([e]).keys()) found.set(id, Math.max(found.get(id) ?? at, at));
      }
      return found;
    });
  }

  /** `line` of `source` is `version`: a fold copy of it there, or the version itself, rung on
   * `source` and taken off before (up to the tolerance after) the fold that made `carry` on `on`. */
  backs(line: OrderLine, version: string, source: Order, carry: string, on: Order): boolean {
    const id = idOf(line.id);
    if (id !== version) return this.versions(source).get(id) === version;
    const fold = this.raced(on, source).get(carry);
    return fold !== undefined && line.void != null && us(line.void.at) < fold + CLOCK_SKEW_US;
  }
}

/** The carried voids among `orders` the corte leaves out, each as `${bill id}|${line id}` in lower
 * case (`onceKey`; #1565 security round 1: a line of another bill under a tied carry's id still
 * counts). A carry reads only the lines of its key and version, a few at most (#1565 item 1). */
export function carriedOnce(orders: readonly Order[]): Set<string> {
  const corte = new Corte(orders);
  const carries = [...corte.docs.values()]
    .flatMap((order) =>
      (order.lines ?? []).map((line) => ({
        order,
        line,
        sources: carriedFrom(line, corte.marks(order)),
      })),
    )
    .filter((c) => c.sources.size > 0)
    .sort((a, b) => byVoidThenId(a.line, b.line));
  const used = new Set<string>();
  const found = new Set<string>();
  for (const { order, line: carry, sources } of carries) {
    const carryId = idOf(carry.id);
    const version = corte.versions(order).get(carryId);
    if (version === undefined || carry.void == null || sources.size > MAX_MARK_SOURCES) continue;
    const at = us(carry.void.at);
    const key = `${offKey(order, carry)}|${version}`;
    for (const sourceId of [...sources].sort()) {
      const source = corte.docs.get(sourceId);
      if (source === undefined || sourceId === idOf(order.id)) continue;
      if (!corte.folded(source, order).has(at)) continue;
      const taken = (corte.backers(source).get(key) ?? []).find(
        (x) =>
          !used.has(idOf(x.id)) &&
          x.void != null &&
          us(x.void.at) < at + CLOCK_SKEW_US &&
          corte.backs(x, version, source, carryId, order),
      );
      if (taken !== undefined) {
        used.add(idOf(taken.id));
        found.add(onceKey(order, carry));
        if (!corte.chained.has(`${sourceId}|${idOf(taken.id)}`)) corte.chain(order, carry, key);
        break;
      }
    }
  }
  return found;
}

/**
 * The lines among `orders` voided after a station received them, and the gross they took off, but
 * a carried take-off tied to the take-off it carries on a bill among `orders` or `known`: other
 * bills a corte counts (only bills with a sale shift, `shiftReport.ts`: a bill no corte sells would
 * back a carry while its own take-off shows nowhere), so a take-off sold in another shift counts
 * there. #1309: a void of some units took those units.
 */
export function kitchenVoids(
  orders: readonly Order[],
  known: readonly Order[] = [],
): { count: number; amount: Centavos } {
  const voided = countedVoids(orders, known).map(([o, l]) => voidedGross(o, l));
  return { count: voided.length, amount: cappedSum(voided) };
}

/**
 * #1686: each void `kitchenVoids` counts, with its bill, in the bills' and lines' order, so the
 * corte's list (`void_items`) holds exactly the voids its count does (the server's
 * `corte_voids.counted_voids`).
 */
export function countedVoids(
  orders: readonly Order[],
  known: readonly Order[] = [],
): [Order, OrderLine][] {
  const once = carriedOnce([...known, ...orders]);
  return orders.flatMap((o) =>
    (o.lines ?? [])
      // #1831: a change of extras that kept or raised the price is no void.
      .filter((l) => countsAsVoid(o, l) && !once.has(onceKey(o, l)))
      .map((l): [Order, OrderLine] => [o, l]),
  );
}
