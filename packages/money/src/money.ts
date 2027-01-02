/**
 * The money rules, as code. The device and the server must both get exactly these numbers.
 *
 * This is `tamal_contracts.money` (packages/api-contracts) ported function by function: the
 * reference implementation of docs/tamal/03-api-contract.md section 4. Keep the two side by
 * side when either changes. `packages/api-contracts/vectors/totals.json` holds the cases both
 * must pass, and `differential.test.ts` compares them on random orders.
 *
 * Rules:
 * 1. Integer centavos everywhere. No float is ever involved (see `exact.ts`).
 * 2. Menu prices include IVA.
 * 3. A line's gross is qty x (unit price + modifiers), rounded half up once.
 * 4. A line discount comes off the gross. The order discount comes off what is left of all
 *    lines, and is shared out to the lines in proportion (largest remainder), so the lines
 *    still add up to the order.
 * 5. The IVA of a line is the tax inside its net: net - round(net / (1 + rate)).
 * 6. An order split in N equal checks gives the first checks the leftover centavos.
 * 7. Tips are not sales: they are summed apart and never taxed.
 * 8. A check is paid when it has a live payment and nothing is due. Its status is computed,
 *    like its amounts.
 * 9. The gross of a check or an order is its total plus its discount: what it would cost with
 *    no discount.
 * 10. A suggested tip is a percent of the total (with IVA, after discounts), rounded half up.
 * 11. A line counts unless it was voided or superseded (`superseded_by`). One that does not
 *     count keeps its gross for the trail and adds nothing.
 *
 * What Python gets from its models, this file checks by hand (the `read...` functions): a
 * fact the server would refuse throws a `MoneyError` here, so a wrong amount is never computed
 * quietly.
 */
import type {
  Centavos,
  Check,
  CheckStatus,
  DecimalString,
  Discount,
  DiscountScope,
  LineAmounts,
  Order,
  OrderLine,
  Payment,
  Totals,
} from '@tamal/api-client';
import {
  abs,
  carried,
  divideHalfUp,
  fraction,
  integer,
  MAX_CENTAVOS,
  min,
  MONEY_LIMITS,
  MoneyError,
  scaled,
  scaleOf,
  sum,
} from './exact';

const QTY_ONE = scaleOf(MONEY_LIMITS.qty);
const HUNDRED_PERCENT = 100n * scaleOf(MONEY_LIMITS.percent);
const RATE_ONE = scaleOf(MONEY_LIMITS.rate);
const MAX_COUNT = BigInt(MONEY_LIMITS.maxCount);

// The facts, read and checked ------------------------------------------------------------------

type DiscountFacts =
  // #1744: `units` is how many of a line's units it makes free; null for all of them
  | { readonly kind: 'courtesy'; readonly units: bigint | null }
  // TM-2111: `cap` is the most a percent takes (what a manager's PIN allowed); null for none.
  // TM-2277: `scope` is the group of lines a percent on the order covers; null for all of them.
  | {
      readonly kind: 'percent';
      readonly percent: bigint;
      readonly cap: bigint | null;
      readonly scope: DiscountScope | null;
    }
  | { readonly kind: 'amount'; readonly amount: bigint };

interface LineFacts {
  /** Millionths. */
  readonly qty: bigint;
  /** Centavos: the unit price plus its modifiers. */
  readonly unit: bigint;
  /** Ten-thousandths. */
  readonly rate: bigint;
  readonly discount: DiscountFacts | null;
}

interface PaymentFacts {
  readonly amount: bigint;
  readonly tip: bigint;
}

/** Centavos before they are checked and turned into the numbers of the contract. */
interface Amounts {
  readonly gross: bigint;
  readonly discount: bigint;
  readonly net: bigint;
  readonly tax: bigint;
}

function readDiscount(discount: Discount | null | undefined, where: string): DiscountFacts | null {
  if (discount == null) return null;
  const kind: string = discount.kind;
  const hasPercent = discount.percent != null;
  const hasAmount = discount.amount != null;
  const units: unknown = discount.qty;
  const cap: unknown = discount.cap;
  const scope: unknown = discount.scope;
  if (cap != null && kind !== 'percent') {
    throw new MoneyError(`${where}: only a percent carries a cap`);
  }
  // TM-2277: the contract's `DiscountScope`, only on a percent
  if (scope != null && (kind !== 'percent' || (scope !== 'food' && scope !== 'drinks'))) {
    throw new MoneyError(`${where}: only a percent carries a scope, food or drinks`);
  }
  if (kind === 'courtesy') {
    if (hasPercent || hasAmount) {
      throw new MoneyError(`${where}: a courtesy carries neither percent nor amount`);
    }
    // #1744 (proposed): how many of the line's units, a whole number like the contract's `Count`
    return { kind, units: units == null ? null : integer(units, `${where}: qty`, 1n, MAX_COUNT) };
  }
  if (units != null) throw new MoneyError(`${where}: only a courtesy carries qty`);
  if (kind === 'percent') {
    if (!hasPercent || hasAmount) {
      throw new MoneyError(`${where}: a percent discount needs percent and no amount`);
    }
    const percent = scaled(discount.percent, MONEY_LIMITS.percent, `${where}: percent`);
    if (percent <= 0n || percent > HUNDRED_PERCENT) {
      throw new MoneyError(`${where}: percent must be above 0 and at most 100`);
    }
    // TM-2111 (proposed): whole centavos from 0, like the contract's `NonNegativeCents`
    return {
      kind,
      percent,
      cap: cap == null ? null : integer(cap, `${where}: cap`, 0n),
      scope: scope ?? null,
    };
  }
  if (kind === 'amount') {
    if (!hasAmount || hasPercent) {
      throw new MoneyError(`${where}: an amount discount needs amount and no percent`);
    }
    return { kind, amount: integer(discount.amount, `${where}: amount`, 1n) };
  }
  throw new MoneyError(`${where}: unknown kind of discount ${JSON.stringify(kind)}`);
}

/** A field the contract lets a client leave out. `null` is not left out: it is refused. */
function orDefault(value: unknown, whenLeftOut: number): unknown {
  return value === undefined ? whenLeftOut : value;
}

/** A list the contract lets a client leave out, which then is empty. */
function listOf<T>(value: readonly T[] | undefined, what: string): readonly T[] {
  if (value === undefined) return [];
  const given: unknown = value;
  if (!Array.isArray(given)) throw new MoneyError(`${what} must be a list`);
  return value;
}

/** A tax rate: never negative, or the tax inside a price would be negative too. */
function readRate(rate: unknown, what: string): bigint {
  const exact = scaled(rate, MONEY_LIMITS.rate, what);
  if (exact < 0n) throw new MoneyError(`${what} cannot be negative`);
  return exact;
}

function readLine(line: OrderLine): LineFacts {
  const where = `line ${line.id}`;
  const qty = scaled(line.qty, MONEY_LIMITS.qty, `${where}: qty`);
  if (qty <= 0n) throw new MoneyError(`${where}: qty must be above 0; to remove a line, void it`);
  let unit = integer(line.price, `${where}: price`, 0n);
  for (const modifier of listOf(line.modifiers, `${where}: modifiers`)) {
    const delta = integer(orDefault(modifier.price_delta, 0), `${where}: modifier price_delta`);
    const times = integer(orDefault(modifier.qty, 1), `${where}: modifier qty`, 1n, MAX_COUNT);
    unit += delta * times;
  }
  // What one unit costs is centavos too. Bounded, qty x unit stays far inside the 28 digits
  // the server multiplies with (Python's Decimal), whatever the quantity.
  if (abs(unit) > MAX_CENTAVOS) {
    throw new MoneyError(`${where}: price plus the modifiers must stay within 2^53 - 1`);
  }
  // TM-2277: a group of lines is for the order's discount alone (the Python model refuses it too)
  if (line.discount?.scope != null) {
    throw new MoneyError(`${where}: a dish's discount has no scope`);
  }
  return {
    qty,
    unit,
    rate: readRate(line.tax_rate, `${where}: tax_rate`),
    discount: readDiscount(line.discount, `${where}: discount`),
  };
}

function readPayment(payment: Payment): PaymentFacts {
  const where = `payment ${payment.id}`;
  const amount = integer(payment.amount, `${where}: amount`, 1n);
  const tip = integer(orDefault(payment.tip, 0), `${where}: tip`, 0n);
  const change = payment.change == null ? 0n : integer(payment.change, `${where}: change`, 0n);
  if (payment.tendered != null) {
    const tendered = integer(payment.tendered, `${where}: tendered`, 1n);
    if (tendered !== amount + tip + change) {
      throw new MoneyError(`${where}: tendered must equal amount + tip + change`);
    }
  }
  return { amount, tip };
}

function unique<T>(values: readonly T[], what: string): Set<T> {
  const seen = new Set(values);
  if (seen.size !== values.length) throw new MoneyError(`the order has the same ${what} twice`);
  return seen;
}

// The rules, on exact integers -----------------------------------------------------------------

function splitExact(total: bigint, parts: bigint): bigint[] {
  if (parts < 1n || total < 0n) {
    throw new MoneyError('parts must be at least 1 and total cannot be negative');
  }
  const base = total / parts;
  const remainder = total % parts;
  const shares: bigint[] = [];
  for (let i = 0n; i < parts; i += 1n) shares.push(i < remainder ? base + 1n : base);
  return shares;
}

function allocateExact(total: bigint, weights: readonly bigint[]): bigint[] {
  if (total < 0n || weights.some((weight) => weight < 0n)) {
    throw new MoneyError('total and weights cannot be negative');
  }
  const weightSum = sum(weights);
  if (weightSum === 0n) {
    if (total !== 0n) throw new MoneyError('nothing to allocate onto');
    return weights.map(() => 0n);
  }
  const parts = weights.map((weight, index) => ({
    index,
    share: (total * weight) / weightSum,
    remainder: (total * weight) % weightSum,
  }));
  const left = total - sum(parts.map((part) => part.share)); // fewer than there are weights
  // Largest remainder first; ties go to the earlier line so the result is deterministic.
  const byRemainder = [...parts].sort((a, b) =>
    a.remainder > b.remainder ? -1 : a.remainder < b.remainder ? 1 : a.index < b.index ? -1 : 1,
  );
  const extra = new Set(byRemainder.slice(0, Number(left)).map((part) => part.index));
  return parts.map((part) => (extra.has(part.index) ? part.share + 1n : part.share));
}

function taxExact(net: bigint, rate: bigint): bigint {
  return net - divideHalfUp(net * RATE_ONE, RATE_ONE + rate);
}

function grossExact(line: LineFacts): bigint {
  const gross = divideHalfUp(line.qty * line.unit, QTY_ONE);
  return gross > 0n ? gross : 0n;
}

/**
 * #1744 (proposed, "cortesia-por-plato"): how many of a line of `qty` (millionths) a courtesy
 * makes free when fewer than all of them; null for the whole line (no `qty` on it, the line has
 * no more units, or it is sold by weight: its quantity is no whole number). The server's
 * `courtesy_units`.
 */
function courtesyUnits(
  discount: DiscountFacts | null,
  qty: bigint | null,
): { units: bigint; of: bigint } | null {
  if (discount?.kind !== 'courtesy' || discount.units === null || qty === null) return null;
  if (qty % QTY_ONE !== 0n || discount.units * QTY_ONE >= qty) return null;
  return { units: discount.units, of: qty / QTY_ONE };
}

/**
 * What a discount takes off `base`. `qty` is the line's quantity in millionths, for a courtesy
 * on some of its units (#1744): those units' even share of `base`, the first units taking the
 * leftover centavos (`splitEvenly`'s rule, with no list per unit). Null: the order's.
 */
function discountExact(base: bigint, discount: DiscountFacts | null, qty: bigint | null): bigint {
  if (discount === null || base <= 0n) return 0n;
  if (discount.kind === 'courtesy') {
    const some = courtesyUnits(discount, qty);
    if (some === null) return base;
    const { units, of } = some;
    return min(base, units * (base / of) + min(units, base % of));
  }
  if (discount.kind === 'percent') {
    const off = min(base, divideHalfUp(base * discount.percent, HUNDRED_PERCENT));
    // TM-2111 (proposed): rounded once above, then held at what the manager's PIN allowed
    return discount.cap === null ? off : min(off, discount.cap);
  }
  return min(base, discount.amount);
}

function lineAmounts(amounts: Amounts): LineAmounts {
  return {
    gross: carried(amounts.gross, 'gross', 0n) as Centavos,
    discount: carried(amounts.discount, 'discount', 0n) as Centavos,
    net: carried(amounts.net, 'net', 0n) as Centavos,
    tax: carried(amounts.tax, 'tax', 0n) as Centavos,
  };
}

function totalsOf(
  total: bigint,
  tax: bigint,
  discount: bigint,
  paidSum: bigint,
  tipSum: bigint,
): Totals {
  // #972: payments each inside the cap can sum past it; the sums stop at the cap, like the server.
  const paid = paidSum > MAX_CENTAVOS ? MAX_CENTAVOS : paidSum;
  const tip = tipSum > MAX_CENTAVOS ? MAX_CENTAVOS : tipSum;
  // #975: total + discount is a sum of two capped sums.
  const gross = total + discount > MAX_CENTAVOS ? MAX_CENTAVOS : total + discount;
  return {
    gross: carried(gross, 'gross', 0n) as Centavos,
    subtotal: carried(total - tax, 'subtotal', 0n) as Centavos,
    discount: carried(discount, 'discount', 0n) as Centavos,
    tax: carried(tax, 'tax', 0n) as Centavos,
    total: carried(total, 'total', 0n) as Centavos,
    tip: carried(tip, 'tip', 0n) as Centavos,
    paid: carried(paid, 'paid', 0n) as Centavos,
    due: carried(total - paid, 'due') as Centavos,
  };
}

/** The sums of some lines: of a check, or of the whole order. */
function sumOf(amounts: readonly Amounts[]): { total: bigint; tax: bigint; discount: bigint } {
  // #975: lines each inside the cap can sum past it; the sums stop at the cap, like the server.
  const capped = (value: bigint): bigint => (value > MAX_CENTAVOS ? MAX_CENTAVOS : value);
  return {
    total: capped(sum(amounts.map((a) => a.net))),
    tax: capped(sum(amounts.map((a) => a.tax))),
    discount: capped(sum(amounts.map((a) => a.discount))),
  };
}

/** #1618: no check shares a dish more than this many ways (`MAX_SHARE_CHECKS` in pos.py). */
const MAX_SHARE_CHECKS = 20;

function readShares(line: OrderLine, checkIds: ReadonlySet<string>): void {
  const sharers: unknown = line.share_check_ids ?? [];
  if (!Array.isArray(sharers)) throw new MoneyError(`${line.id}: share_check_ids is not a list`);
  if (sharers.length === 0) return;
  const ids = sharers as string[];
  if (
    ids.length < 2 ||
    ids.length > MAX_SHARE_CHECKS ||
    new Set(ids).size !== ids.length ||
    !ids.includes(line.check_id)
  ) {
    throw new MoneyError(
      `${line.id}: a shared dish has 2 to ${String(MAX_SHARE_CHECKS)} checks, its check_id among them`,
    );
  }
  for (const id of ids) {
    if (!checkIds.has(id)) {
      throw new MoneyError(`${line.id} points at check ${id}, which is not in the order`);
    }
  }
}

/** The checks that share a dish by `seq` (then id), each with its part of `amounts`. */
function sharesExact(
  sharers: readonly string[],
  seqOf: ReadonlyMap<string, number>,
  amounts: Amounts,
): { checkId: string; amounts: Amounts }[] {
  const ids = [...sharers].sort(
    (a, b) => (seqOf.get(a) ?? 0) - (seqOf.get(b) ?? 0) || (a < b ? -1 : a > b ? 1 : 0),
  );
  const n = BigInt(ids.length);
  const net = splitExact(amounts.net, n);
  const tax = splitExact(amounts.tax, n);
  const discount = splitExact(amounts.discount, n);
  return ids.map((checkId, i) => ({
    checkId,
    amounts: { gross: 0n, net: net[i] ?? 0n, tax: tax[i] ?? 0n, discount: discount[i] ?? 0n },
  }));
}

/** #1618: one check's part of a shared dish ("½ Guacamole $45.00"). */
export interface LineShare {
  checkId: string;
  /** 1 for the first check by `seq`. */
  part: number;
  /** How many checks share the dish. */
  parts: number;
  total: Centavos;
  tax: Centavos;
  discount: Centavos;
}

/**
 * #1618 (proposed): what each check that shares `line` pays of it, the checks by `seq` (then id),
 * each of the line's net, IVA and discount divided evenly with the leftover centavos to the first
 * (money rule 9, `line_shares` in money.py). Empty for a line no checks share. `line` has its
 * amounts computed (`computeOrder`).
 */
export function lineShares(line: OrderLine, checks: readonly Check[]): LineShare[] {
  const sharers = line.share_check_ids ?? [];
  if (sharers.length === 0) return [];
  const seqOf = new Map(checks.map((check) => [check.id, check.seq]));
  const a = line.amounts;
  const parts = sharesExact(sharers, seqOf, {
    gross: 0n,
    net: integer(a.net, 'net', 0n),
    tax: integer(a.tax, 'tax', 0n),
    discount: integer(a.discount, 'discount', 0n),
  });
  return parts.map(({ checkId, amounts }, i) => ({
    checkId,
    part: i + 1,
    parts: parts.length,
    total: carried(amounts.net, 'total', 0n) as Centavos,
    tax: carried(amounts.tax, 'tax', 0n) as Centavos,
    discount: carried(amounts.discount, 'discount', 0n) as Centavos,
  }));
}

/**
 * Each amount in `n` even parts, its leftover centavos handed to the parts in turn, amount by
 * amount, each starting where the one before stopped (`_handed_round` in money.py).
 */
function handedRound(amounts: readonly bigint[], n: bigint): bigint[][] {
  let start = 0n;
  return amounts.map((amount) => {
    const base = amount / n;
    const rest = amount - base * n;
    const parts = Array.from({ length: Number(n) }, () => base);
    for (let k = 0n; k < rest; k += 1n) {
      const at = Number((start + k) % n);
      parts[at] = (parts[at] ?? 0n) + 1n;
    }
    start = (start + rest) % n;
    return parts;
  });
}

/** The ids of a pool's checks, by `seq` then id, and their key. */
function shareOrder(sharers: readonly string[], seqOf: ReadonlyMap<string, number>): string[] {
  return [...sharers].sort(
    (a, b) => (seqOf.get(a) ?? 0) - (seqOf.get(b) ?? 0) || (a < b ? -1 : a > b ? 1 : 0),
  );
}

interface SharedRow {
  line: OrderLine;
  amounts: Amounts;
}
interface PooledLine {
  line: OrderLine;
  parts: { checkId: string; amounts: Amounts }[];
}

/** #1695: the pools of the counting dishes that exactly the same checks share. */
function sharePools(
  lines: readonly SharedRow[],
  seqOf: ReadonlyMap<string, number>,
): Map<string, PooledLine> {
  const pools = new Map<string, { ids: string[]; members: SharedRow[] }>();
  for (const each of lines) {
    const sharers = each.line.share_check_ids ?? [];
    if (sharers.length === 0) continue;
    const ids = shareOrder(sharers, seqOf);
    const key = ids.join(' ');
    const pool = pools.get(key);
    if (pool) pool.members.push(each);
    else pools.set(key, { ids, members: [each] });
  }
  const out = new Map<string, PooledLine>();
  for (const { ids, members } of pools.values()) {
    const n = BigInt(ids.length);
    const sorted = [...members].sort((a, b) => {
      const [x, y] = [a.line.id.toLowerCase(), b.line.id.toLowerCase()];
      return x < y ? -1 : x > y ? 1 : 0;
    });
    const nets = handedRound(
      sorted.map((m) => m.amounts.net),
      n,
    );
    const taxes = handedRound(
      sorted.map((m) => m.amounts.tax),
      n,
    );
    const discounts = handedRound(
      sorted.map((m) => m.amounts.discount),
      n,
    );
    sorted.forEach((member, i) => {
      out.set(member.line.id, {
        line: member.line,
        parts: ids.map((checkId, k) => ({
          checkId,
          amounts: {
            gross: 0n,
            net: nets[i]?.[k] ?? 0n,
            tax: taxes[i]?.[k] ?? 0n,
            discount: discounts[i]?.[k] ?? 0n,
          },
        })),
      });
    });
  }
  return out;
}

/**
 * #1695 (proposed, recommended default, waiter loop r26): what each check pays of every counting
 * dish that checks share (money rule 9, `share_parts` in money.py). The dishes that exactly the
 * same checks share are one pool, divided once (the first check by `seq` takes the leftover
 * centavos), so seats grouped to split equally pay equal parts to the centavo; each dish's part
 * on a check adds up to that check's part of the pool. A pool of one dish is `lineShares`. The
 * lines have their amounts computed (`computeOrder`); keyed by line id.
 */
export function shareParts(
  lines: readonly OrderLine[],
  checks: readonly Check[],
): Map<string, LineShare[]> {
  const seqOf = new Map(checks.map((check) => [check.id, check.seq]));
  const counting = lines
    .filter((line) => counts(line) && (line.share_check_ids ?? []).length > 0)
    .map((line) => {
      const a = line.amounts;
      return {
        line,
        amounts: {
          gross: 0n,
          net: integer(a.net, 'net', 0n),
          tax: integer(a.tax, 'tax', 0n),
          discount: integer(a.discount, 'discount', 0n),
        },
      };
    });
  const out = new Map<string, LineShare[]>();
  for (const [id, { parts }] of sharePools(counting, seqOf)) {
    out.set(
      id,
      parts.map(({ checkId, amounts }, i) => ({
        checkId,
        part: i + 1,
        parts: parts.length,
        total: carried(amounts.net, 'total', 0n) as Centavos,
        tax: carried(amounts.tax, 'tax', 0n) as Centavos,
        discount: carried(amounts.discount, 'discount', 0n) as Centavos,
      })),
    );
  }
  return out;
}

// The public functions, with the names of money.py ---------------------------------------------

/** A decimal string to the nearest integer, a half away from zero: "2.5" is 3, "-2.5" is -3. */
export function roundHalfUp(value: DecimalString): number {
  return carried(divideHalfUp(...fraction(value, 'value')), 'the rounded value');
}

/** Divide centavos in equal parts; the first parts take the remainder. Always sums to total. */
export function splitEvenly(total: Centavos, parts: number): Centavos[] {
  const shares = splitExact(integer(total, 'total'), integer(parts, 'parts'));
  return shares.map((share) => carried(share, 'part') as Centavos);
}

/** Share `total` in proportion to `weights` (largest remainder). Always sums to total. */
export function allocate(total: Centavos, weights: readonly Centavos[]): Centavos[] {
  const shares = allocateExact(
    integer(total, 'total'),
    weights.map((weight) => integer(weight, 'weight')),
  );
  return shares.map((share) => carried(share, 'share') as Centavos);
}

/** The IVA inside an amount that already includes it. */
export function taxIncluded(net: Centavos, rate: DecimalString): Centavos {
  const tax = taxExact(integer(net, 'net'), readRate(rate, 'rate'));
  return carried(tax, 'tax') as Centavos;
}

/** qty x (unit price + modifiers), rounded half up once. Never below 0. */
export function lineGross(line: OrderLine): Centavos {
  return carried(grossExact(readLine(line)), 'gross', 0n) as Centavos;
}

/** What a discount takes off `base`: never more than `base`, and 0 when there is none. */
export function discountAmount(
  base: Centavos,
  discount: Discount | null | undefined,
  /** #1744: the line's quantity, for a courtesy on some of its units; left out: the order's. */
  qty?: DecimalString,
): Centavos {
  const units = qty === undefined ? null : scaled(qty, MONEY_LIMITS.qty, 'qty');
  const amount = discountExact(integer(base, 'base'), readDiscount(discount, 'discount'), units);
  return carried(amount, 'discount') as Centavos;
}

/**
 * #1744 (proposed, "cortesia-por-plato"): how many units of `line` its courtesy makes free when
 * that is fewer than all of them, else null (a whole courtesy, any other discount, none). The
 * line shows "2 × Gringa · 1 cortesía" and the corte lists those units.
 */
export function courtesyUnitsOf(line: Pick<OrderLine, 'id' | 'qty' | 'discount'>): number | null {
  if (line.discount?.kind !== 'courtesy' || line.discount.qty == null) return null;
  // Only for showing: a line the engine would refuse reads as a plain courtesy, never a crash.
  try {
    const where = `line ${line.id}`;
    const qty = scaled(line.qty, MONEY_LIMITS.qty, `${where}: qty`);
    const some = courtesyUnits(readDiscount(line.discount, `${where}: discount`), qty);
    return some === null ? null : Number(some.units);
  } catch {
    return null;
  }
}

/** A line counts unless it was voided, or superseded by a line that replaced it. */
export function counts(line: OrderLine): boolean {
  return line.void == null && line.superseded_by == null;
}

/**
 * TM-2277 ("descuento-grupo"): whether a percent on the order for `scope` covers `line`; the twin
 * of `tamal_contracts.money.in_scope`. No scope: every line. "Solo comida" (`food`): a line whose
 * kind is set and is not a drink. "Solo bebidas" (`drinks`): a drink. A line with no kind (an
 * older tablet's) is in neither group.
 */
export function inScope(
  line: Pick<OrderLine, 'kind'>,
  scope: DiscountScope | null | undefined,
): boolean {
  if (scope == null) return true;
  if (line.kind == null) return false;
  return (line.kind === 'drink') === (scope === 'drinks');
}

/**
 * What the order's discount comes off: the lines that count, each after its own discount (money
 * rule 4); the twin of `tamal_contracts.money.order_discount_base`. TM-2111: the base a tablet
 * works a manager's cap out of. Like `cappedSum` (#981) it stops at the money cap, never throws
 * for lines that together pass it.
 */
export function orderDiscountBase(
  order: Pick<Order, 'lines'> & { readonly discount?: Discount | null },
  scope?: DiscountScope | null,
): Centavos {
  // TM-2277: the lines of the group the order's discount covers, or of `scope` when given (a
  // sheet works out what a group is worth before it gives the discount).
  const group = scope === undefined ? (order.discount?.scope ?? null) : scope;
  const covered = (line: OrderLine) => counts(line) && inScope(line, group);
  const afterOwn = (order.lines ?? []).filter(covered).map((line) => {
    const facts = readLine(line);
    const gross = grossExact(facts);
    return gross - discountExact(gross, facts.discount, facts.qty);
  });
  return Number(min(sum(afterOwn), MAX_CENTAVOS)) as Centavos;
}

/**
 * TM-2111 (proposed): what the order's percent would take with no cap, and its cap, when the cap
 * holds it back (a dish was rung after the manager's PIN); else null. The foot then says
 * "Descuento hasta $45.00 · Pedir PIN para ampliar". Only for showing: an order the engine
 * would refuse reads as not held, never a crash.
 */
export function heldAtCap(order: Pick<Order, 'lines' | 'discount'>): {
  cap: Centavos;
  uncapped: Centavos;
} | null {
  const off = order.discount;
  if (off?.kind !== 'percent' || off.cap == null) return null;
  try {
    const uncapped = discountAmount(orderDiscountBase(order), { ...off, cap: null });
    return uncapped > off.cap ? { cap: off.cap, uncapped } : null;
  } catch {
    return null;
  }
}

/** Paid: it has a live payment and nothing is due. A reversal makes it open again. */
export function checkStatus(totals: Totals): CheckStatus {
  return totals.paid > 0 && totals.due <= 0 ? 'paid' : 'open';
}

/**
 * Return a copy of the order with every amount, and the status of each check, recomputed from
 * its facts. The order given is not changed. Lines are taken in the order they come: keep them
 * by `created_at`, then `id`, as every merged document has them (contract section 4, rule 5).
 */
export function computeOrder(order: Order): Order {
  const orderLines = listOf(order.lines, 'lines');
  const payments = listOf(order.payments, 'payments');
  const splitMode: unknown = order.split_mode;
  if (
    ![undefined, 'none', 'by_item', 'equal', 'by_seat'].includes(splitMode as string | undefined)
  ) {
    throw new MoneyError(`unknown split_mode ${JSON.stringify(splitMode)}`);
  }
  const checkIds = unique(
    order.checks.map((check) => check.id),
    'check id',
  );
  if (checkIds.size === 0) throw new MoneyError('an order has at least one check');
  // #1369: the Python `Order` model refuses it too; the shared dishes would drop out of every check.
  if (
    order.split_mode === 'by_seat' &&
    order.checks.filter((check) => check.in_split !== false).length < 2
  ) {
    throw new MoneyError('a by_seat split needs at least two checks in the split');
  }
  unique(
    order.checks.map((check) => integer(check.seq, `check ${check.id}: seq`, 1n, MAX_COUNT)),
    'check seq',
  );
  unique(
    orderLines.map((line) => line.id),
    'line id',
  );
  unique(
    payments.map((payment) => payment.id),
    'payment id',
  );
  for (const { id, check_id } of [...orderLines, ...payments]) {
    if (!checkIds.has(check_id)) {
      throw new MoneyError(`${id} points at check ${check_id}, which is not in the order`);
    }
  }
  // #1618: the Python `OrderLine` and `Order` models refuse these shares too.
  for (const line of orderLines) readShares(line, checkIds);
  const seqOf = new Map(order.checks.map((check) => [check.id, check.seq]));
  const sharedApart = order.split_mode !== 'equal';

  const rows = orderLines.map((line) => {
    const facts = readLine(line);
    return { line, facts, gross: grossExact(facts) };
  });
  const live = rows
    .filter((row) => counts(row.line))
    .map((row) => {
      const ownDiscount = discountExact(row.gross, row.facts.discount, row.facts.qty);
      return { row, ownDiscount, afterOwn: row.gross - ownDiscount };
    });
  const offOrder = readDiscount(order.discount, 'order discount');
  // TM-2277: the order's discount comes off the lines it covers and is shared over them alone.
  const group = offOrder?.kind === 'percent' ? offOrder.scope : null;
  const coveredAt = live.flatMap((each, position) =>
    inScope(each.row.line, group) ? [position] : [],
  );
  const weights = coveredAt.map((position) => live[position]?.afterOwn ?? 0n);
  const orderDiscount = discountExact(sum(weights), offOrder, null);
  const groupShares = allocateExact(orderDiscount, weights);
  const shared: bigint[] = live.map(() => 0n);
  coveredAt.forEach((position, i) => {
    shared[position] = groupShares[i] ?? 0n;
  });

  const amountsOf = new Map<OrderLine, Amounts>();
  const ofCheck = new Map<string, Amounts[]>();
  // #1289: in a split by seat a dish with no seat is shared by the checks of the split.
  const bySeat = order.split_mode === 'by_seat';
  const sharedByAll: Amounts[] = [];
  const sharedRows: SharedRow[] = [];
  live.forEach(({ row, ownDiscount }, position) => {
    const discount = ownDiscount + (shared[position] ?? 0n);
    const net = row.gross - discount;
    const amounts = { gross: row.gross, discount, net, tax: taxExact(net, row.facts.rate) };
    amountsOf.set(row.line, amounts);
    const sameCheck = ofCheck.get(row.line.check_id);
    const sharers = row.line.share_check_ids ?? [];
    if (sharedApart && sharers.length > 0) {
      // #1618: each check that shares the dish takes its part; #1695: as one pool with the
      // dishes the same checks share, divided once below.
      sharedRows.push({ line: row.line, amounts });
    } else if (bySeat && row.line.seat == null) sharedByAll.push(amounts);
    else if (sameCheck) sameCheck.push(amounts);
    else ofCheck.set(row.line.check_id, [amounts]);
  });
  for (const { parts } of sharePools(sharedRows, seqOf).values()) {
    for (const part of parts) {
      const list = ofCheck.get(part.checkId);
      if (list) list.push(part.amounts);
      else ofCheck.set(part.checkId, [part.amounts]);
    }
  }
  const lines: OrderLine[] = rows.map(({ line, gross }) => ({
    ...line,
    // A line that does not count (voided, or superseded) has no entry: it keeps its gross
    // for the trail and adds nothing.
    amounts: lineAmounts(amountsOf.get(line) ?? { gross, discount: 0n, net: 0n, tax: 0n }),
  }));
  const whole = sumOf([...amountsOf.values()]);

  // Live payments are the ones with no reversal. Every payment is checked, also a reversed one.
  const paidOf = new Map<string, PaymentFacts>();
  let paid = 0n;
  let tip = 0n;
  for (const payment of payments) {
    const money = readPayment(payment);
    if (payment.reversal != null) continue;
    const before = paidOf.get(payment.check_id) ?? { amount: 0n, tip: 0n };
    paidOf.set(payment.check_id, {
      amount: before.amount + money.amount,
      tip: before.tip + money.tip,
    });
    paid += money.amount;
    tip += money.tip;
  }

  const ordered = [...order.checks].sort((a, b) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0));
  const parts = BigInt(ordered.length);
  const equal =
    order.split_mode === 'equal'
      ? {
          total: splitExact(whole.total, parts),
          tax: splitExact(whole.tax, parts),
          discount: splitExact(whole.discount, parts),
        }
      : null;
  // The shared dishes' total, tax and discount, divided over the checks that are in the split.
  const members = ordered.filter((check) => check.in_split !== false);
  const sharedSums = sumOf(sharedByAll);
  const share =
    sharedByAll.length > 0 && members.length > 0
      ? {
          total: splitExact(sharedSums.total, BigInt(members.length)),
          tax: splitExact(sharedSums.tax, BigInt(members.length)),
          discount: splitExact(sharedSums.discount, BigInt(members.length)),
        }
      : null;
  const capped = (value: bigint): bigint => (value > MAX_CENTAVOS ? MAX_CENTAVOS : value);
  const byCheck = new Map<string, Totals>();
  ordered.forEach((check, position) => {
    const own = sumOf(ofCheck.get(check.id) ?? []);
    const at = members.indexOf(check);
    const mine = equal
      ? {
          total: equal.total[position] ?? 0n,
          tax: equal.tax[position] ?? 0n,
          discount: equal.discount[position] ?? 0n,
        }
      : share && at >= 0
        ? {
            total: capped(own.total + (share.total[at] ?? 0n)),
            tax: capped(own.tax + (share.tax[at] ?? 0n)),
            discount: capped(own.discount + (share.discount[at] ?? 0n)),
          }
        : own;
    const money = paidOf.get(check.id) ?? { amount: 0n, tip: 0n };
    byCheck.set(check.id, totalsOf(mine.total, mine.tax, mine.discount, money.amount, money.tip));
  });

  const checks: Check[] = order.checks.map((check) => {
    const totals = byCheck.get(check.id) ?? totalsOf(0n, 0n, 0n, 0n, 0n);
    return { ...check, totals, status: checkStatus(totals) };
  });
  return {
    ...order,
    ...(order.lines === undefined ? {} : { lines }),
    checks,
    totals: totalsOf(whole.total, whole.tax, whole.discount, paid, tip),
  };
}

const AMOUNTS = ['gross', 'discount', 'net', 'tax'] as const;
const TOTALS = ['gross', 'subtotal', 'discount', 'tax', 'total', 'tip', 'paid', 'due'] as const;

function sameTotals(a: Totals, b: Totals | undefined): boolean {
  return b !== undefined && TOTALS.every((key) => a[key] === b[key]);
}

function sameAmounts(a: LineAmounts, b: LineAmounts | undefined): boolean {
  return b !== undefined && AMOUNTS.every((key) => a[key] === b[key]);
}

/**
 * True when the amounts on the document are the ones these rules give. A check's status is not
 * an amount: a stale one is corrected, not reported.
 */
export function totalsMatch(order: Order): boolean {
  const fresh = computeOrder(order);
  return (
    sameTotals(fresh.totals, order.totals) &&
    fresh.checks.every((check, i) => sameTotals(check.totals, order.checks[i]?.totals)) &&
    (fresh.lines ?? []).every((line, i) => sameAmounts(line.amounts, order.lines?.[i]?.amounts))
  );
}

/** One suggested tip: the percent it was asked for, and what it comes to. */
export interface TipSuggestion {
  percent: DecimalString;
  amount: Centavos;
}

/**
 * The tip each percent suggests for a check or an order: that percent of its `total` (with
 * IVA, after discounts), rounded half up. In the order of `percents`
 * (`PosSettings.tip_presets_pct`). A `MoneyError` for a negative percent, or a total or a tip
 * the contract cannot carry.
 */
export function tipSuggestions(
  total: Centavos,
  percents: readonly DecimalString[],
): TipSuggestion[] {
  const base = integer(total, 'total', 0n);
  return percents.map((percent) => {
    const exact = scaled(percent, MONEY_LIMITS.percent, 'tip percent');
    if (exact < 0n) throw new MoneyError('a tip percent cannot be negative');
    const tip = divideHalfUp(base * exact, HUNDRED_PERCENT);
    return { percent, amount: carried(tip, 'the tip', 0n) as Centavos };
  });
}

/**
 * #858 (proposed): the tips of a check together over this percent of its total are a big tip,
 * which a person without `pos.discount` needs a manager's PIN for. `BIG_TIP_PCT` in
 * `tamal_contracts.money`.
 */
export const BIG_TIP_PCT = 30;

/**
 * Whether `tips` (all the live tips of a check, the new one included) are more than
 * `BIG_TIP_PCT` percent of the check's `total`. Whole centavos, exact, no rounding. A
 * `MoneyError` for anything that is not whole centavos.
 */
export function isBigTip(tips: Centavos, total: Centavos): boolean {
  return integer(tips, 'tips', 0n) * 100n > integer(total, 'total', 0n) * BigInt(BIG_TIP_PCT);
}

/** The amounts of a cash shift, all in centavos. */
export interface ExpectedCash {
  openingFloat: Centavos;
  /** amount + tip of every live cash payment. Change is already out of it. */
  cashPayments: Centavos;
  cashIn: Centavos;
  cashOut: Centavos;
  withdrawals: Centavos;
  /** The signed effect of the corrections. 0 when left out. */
  corrections?: Centavos;
}

/**
 * What should be in the drawer. `cashPayments` is amount + tip of every live cash payment
 * (change is already out of it, because `amount` is what was applied).
 */
export function expectedCash(cash: ExpectedCash): Centavos {
  const expected =
    integer(cash.openingFloat, 'openingFloat') +
    integer(cash.cashPayments, 'cashPayments') +
    integer(cash.cashIn, 'cashIn') -
    integer(cash.cashOut, 'cashOut') -
    integer(cash.withdrawals, 'withdrawals') +
    integer(cash.corrections ?? 0, 'corrections');
  return carried(expected, 'the expected cash') as Centavos;
}
