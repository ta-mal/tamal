/**
 * Random orders for the property tests (fast-check).
 *
 * - `anOrder()`: orders a restaurant could have, in the form a device pushes (lines by
 *   `created_at` then `id`, checks numbered as the server numbers them): fractional
 *   quantities, modifiers, line and order discounts, voids, splits by item and in equal
 *   parts, payments with tips, change and reversals.
 * - `aHostileOrder()`: the same, with one to three facts replaced by a value at or beyond a
 *   limit of the contract. Either both implementations refuse it, or both give the same
 *   amounts.
 *
 * Every decimal is built from an integer and written as text, never from a float.
 */
import {
  type Centavos,
  type Check,
  type DecimalString,
  type Discount,
  type LineModifier,
  type Order,
  type OrderLine,
  type Payment,
  type PaymentMethod,
  type SplitMode,
} from '@tamal/api-client';
import fc from 'fast-check';
import { computeOrder } from '../index';
import { id, noAmounts, noTotals, STAFF, T0 } from './build';

const MAX = Number.MAX_SAFE_INTEGER;

/** `units` / 10^decimals as the shortest plain decimal: (350000n, 6) is "0.35". */
export function fromUnits(units: bigint, decimals: number): string {
  const digits = (units < 0n ? -units : units).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return (units < 0n ? '-' : '') + whole + (fraction ? `.${fraction}` : '');
}

/** The same value written with zeros that change nothing: "1.5", "01.5", "1.500". */
function dressed(plain: fc.Arbitrary<string>): fc.Arbitrary<string> {
  return fc
    .tuple(plain, fc.constantFrom('', '', '', '0', '00'), fc.constantFrom('', '', '', '0', '000'))
    .map(([text, leading, trailing]) => {
      const withPoint = trailing && !text.includes('.') ? `${text}.` : text;
      const sign = withPoint.startsWith('-') ? '-' : '';
      return sign + leading + withPoint.slice(sign.length) + trailing;
    });
}

// What a restaurant sells ----------------------------------------------------------------------

interface DiscountSeed {
  kind: 'percent' | 'amount' | 'courtesy';
  percent?: string;
  amount?: number;
}

interface LineSeed {
  price: number;
  qty: string;
  rate: string;
  modifiers: { delta: number | undefined; qty: number | undefined }[];
  discount: DiscountSeed | null;
  voided: boolean;
  checkPick: number;
  secondsLater: number;
}

interface PaymentSeed {
  checkPick: number;
  method: PaymentMethod;
  amount: number;
  tip: number | undefined;
  change: number | undefined;
  reversed: boolean;
}

interface OrderSeed {
  lines: LineSeed[];
  members: number;
  extras: number;
  seqGaps: number[];
  seqReversed: boolean;
  checksReversed: boolean;
  modePick: number;
  discount: DiscountSeed | null;
  payments: PaymentSeed[];
  /** Per check: pay exactly what it owes, so some checks end up paid. */
  settle: boolean[];
  allVoided: boolean;
}

export interface OrderSize {
  /** How many lines at most (default 12). */
  maxLines?: number;
  minLines?: number;
  /** Amounts near the largest the contract carries, instead of restaurant prices. */
  large?: boolean;
}

const oneIn = (n: number): fc.Arbitrary<boolean> =>
  fc.integer({ min: 1, max: n }).map((x) => x === 1);

function aDiscount(large: boolean): fc.Arbitrary<DiscountSeed | null> {
  const percent = fc.oneof(
    fc.integer({ min: 1, max: 100 }).map(String),
    fc.bigInt({ min: 1n, max: 1_000_000n }).map((units) => fromUnits(units, 4)),
    fc.constantFrom('100', '50', '33.3333', '0.0001', '99.9999'),
  );
  return fc.oneof(
    { weight: 6, arbitrary: fc.constant(null) },
    {
      weight: 2,
      arbitrary: dressed(percent).map((value): DiscountSeed => ({
        kind: 'percent',
        percent: value,
      })),
    },
    {
      weight: 2,
      arbitrary: fc
        .integer({ min: 1, max: large ? 10 ** 15 : 20_000 })
        .map((amount): DiscountSeed => ({ kind: 'amount', amount })),
    },
    { weight: 1, arbitrary: fc.constant<DiscountSeed>({ kind: 'courtesy' }) },
  );
}

function aLine(large: boolean): fc.Arbitrary<LineSeed> {
  const price = large
    ? fc.integer({ min: 0, max: 10 ** 12 })
    : fc.oneof(
        { weight: 1, arbitrary: fc.constant(0) },
        { weight: 6, arbitrary: fc.integer({ min: 1, max: 1000 }).map((n) => n * 50) },
        { weight: 3, arbitrary: fc.integer({ min: 0, max: 5_000_000 }) },
      );
  const qty = fc.oneof(
    { weight: 5, arbitrary: fc.constantFrom('1', '2', '3', '4', '10') },
    {
      weight: 3,
      arbitrary: fc.constantFrom('0.5', '0.001', '0.333', '1.275', '0.350', '0.125', '0.000001'),
    },
    {
      weight: 3,
      arbitrary: fc
        .bigInt({ min: 1n, max: large ? 1_000_000_000n : 25_000_000n })
        .map((units) => fromUnits(units, 6)),
    },
  );
  const rate = fc.oneof(
    { weight: 6, arbitrary: fc.constant('0.16') },
    { weight: 2, arbitrary: fc.constantFrom('0.08', '0') },
    {
      weight: 2,
      arbitrary: fc.bigInt({ min: 0n, max: 9999n }).map((units) => fromUnits(units, 4)),
    },
    {
      weight: 1,
      arbitrary: fc.bigInt({ min: 0n, max: 99_999n }).map((units) => fromUnits(units, 4)),
    },
  );
  return fc.record({
    price,
    qty: dressed(qty),
    rate: dressed(rate),
    modifiers: fc.array(
      fc.record({
        delta: fc.option(fc.integer({ min: -2000, max: 5000 }), { nil: undefined }),
        qty: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
      }),
      { maxLength: 3 },
    ),
    discount: aDiscount(large),
    voided: oneIn(10),
    checkPick: fc.nat(1000),
    secondsLater: fc.integer({ min: 0, max: 2 }),
  });
}

function aPayment(large: boolean): fc.Arbitrary<PaymentSeed> {
  return fc.record({
    checkPick: fc.nat(1000),
    method: fc.constantFrom<PaymentMethod>('cash', 'card', 'transfer', 'voucher', 'other'),
    amount: fc.integer({ min: 1, max: large ? 10 ** 15 : 300_000 }),
    tip: fc.option(fc.integer({ min: 0, max: 10_000 }), { nil: undefined }),
    change: fc.option(fc.integer({ min: 0, max: 20_000 }), { nil: undefined }),
    reversed: oneIn(5),
  });
}

function aSeed(size: OrderSize): fc.Arbitrary<OrderSeed> {
  const large = size.large ?? false;
  return fc.record({
    lines: fc.array(aLine(large), {
      minLength: size.minLines ?? 0,
      maxLength: size.maxLines ?? 12,
    }),
    members: fc.integer({ min: 1, max: 5 }),
    extras: fc.integer({ min: 0, max: 2 }),
    seqGaps: fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 5, maxLength: 5 }),
    seqReversed: fc.boolean(),
    checksReversed: fc.boolean(),
    modePick: fc.nat(9),
    discount: aDiscount(large),
    payments: fc.array(aPayment(large), { maxLength: 4 }),
    settle: fc.array(oneIn(3), { minLength: 7, maxLength: 7 }),
    allVoided: oneIn(25),
  });
}

function discountOf(seed: DiscountSeed | null): { discount?: Discount } {
  if (seed === null) return {};
  return {
    discount: {
      kind: seed.kind,
      ...(seed.percent === undefined ? {} : { percent: seed.percent as DecimalString }),
      ...(seed.amount === undefined ? {} : { amount: seed.amount as Centavos }),
      reason_code: 'promo',
      at: T0,
      by: STAFF,
    },
  };
}

/** `seconds` after 14:00:00 on the day of the tests, as the contract writes an instant. */
function at(seconds: number): string {
  const mm = String(Math.trunc(seconds / 60) % 60).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  return `2026-12-01T14:${mm}:${ss}-06:00`;
}

function build(seed: OrderSeed): Order {
  // Checks: the ones of the split first, then the ones something still points at, numbered
  // after them in id order (as the server numbers them, contract section 5.1).
  const count = seed.members + seed.extras;
  const pick = (n: number): number => n % count;
  const used = new Set([
    ...seed.lines.map((line) => pick(line.checkPick)),
    ...seed.payments.map((payment) => pick(payment.checkPick)),
  ]);
  let seq = 0;
  const memberSeqs = Array.from({ length: seed.members }, (_, i) => {
    seq += 1 + (seed.seqGaps[i] ?? 0);
    return seq;
  });
  if (seed.seqReversed) memberSeqs.reverse();
  const numbered = [
    ...memberSeqs.map((memberSeq, index) => ({ index, seq: memberSeq, inSplit: true })),
    ...Array.from({ length: seed.extras }, (_, i) => seed.members + i)
      .filter((index) => used.has(index))
      .map((index, n) => ({ index, seq: seq + 1 + n, inSplit: false })),
  ];
  const modes: readonly SplitMode[] =
    seed.members === 1
      ? ['none', 'none', 'by_item']
      : ['equal', 'equal', 'by_item', 'by_item', 'none'];
  const mode = modes[seed.modePick % modes.length] ?? 'none';
  const bySeq = [...numbered].sort((a, b) => a.seq - b.seq);
  const checks: Check[] = numbered.map((each) => ({
    id: id(1, each.index),
    seq: each.seq,
    status: 'open',
    totals: noTotals(),
    ...(each.inSplit ? {} : { in_split: false }),
    ...(mode === 'equal'
      ? { equal_part: { part: bySeq.indexOf(each) + 1, parts: numbered.length } }
      : {}),
  }));
  if (seed.checksReversed) checks.reverse();

  let seconds = 0;
  const lines: OrderLine[] = seed.lines.map((line, n) => {
    seconds += line.secondsLater;
    const modifiers: LineModifier[] = line.modifiers.map((each, m) => ({
      group_id: id(4, m),
      option_id: id(5, m),
      name: `Mod ${m}`,
      ...(each.delta === undefined ? {} : { price_delta: each.delta as Centavos }),
      ...(each.qty === undefined ? {} : { qty: each.qty }),
    }));
    return {
      id: id(2, n),
      menu_item_id: id(3, n),
      name: `Item ${n}`,
      qty: line.qty as DecimalString,
      unit_price: line.price as Centavos,
      tax_rate: line.rate as DecimalString,
      check_id: id(1, pick(line.checkPick)),
      created_at: at(seconds),
      created_by: STAFF,
      device_id: id(7, 2),
      ...(modifiers.length > 0 ? { modifiers } : {}),
      ...discountOf(line.discount),
      ...(line.voided || seed.allVoided
        ? { void: { at: T0, by: STAFF, reason_code: 'wrong_item', was_prepared: n % 2 === 0 } }
        : {}),
      amounts: noAmounts(),
    };
  });

  const payments: Payment[] = seed.payments.map((payment, n) => {
    const tip = payment.tip ?? 0;
    const cash = payment.method === 'cash' && payment.change !== undefined;
    return {
      id: id(6, n),
      check_id: id(1, pick(payment.checkPick)),
      shift_id: id(7, 4),
      method: payment.method,
      amount: payment.amount as Centavos,
      ...(payment.tip === undefined ? {} : { tip: payment.tip as Centavos }),
      ...(cash
        ? {
            tendered: (payment.amount + tip + (payment.change ?? 0)) as Centavos,
            change: payment.change as Centavos,
          }
        : {}),
      created_at: T0,
      created_by: STAFF,
      device_id: id(7, 2),
      ...(payment.reversed ? { reversal: { at: T0, by: STAFF, reason_code: 'wrong_method' } } : {}),
    };
  });

  const draft: Order = {
    id: id(9, 1),
    location_id: id(7, 3),
    business_date: '2026-12-01',
    folio: 'A-0001',
    channel: 'dine_in',
    status: 'open',
    ...(mode === 'none' && seed.modePick % 2 === 0 ? {} : { split_mode: mode }),
    opened_at: T0,
    opened_by: STAFF,
    assigned_to: STAFF,
    device_id: id(7, 2),
    updated_at: T0,
    checks,
    lines,
    ...discountOf(seed.discount),
    payments,
    totals: noTotals(),
  };

  // Some checks are paid in full: the amount is whatever the check owes, so the builder has to
  // compute it. Orders with amounts the contract cannot carry are left as they are.
  let computed: Order;
  try {
    computed = computeOrder(draft);
  } catch {
    return draft;
  }
  const settled: Payment[] = computed.checks.flatMap((each, n) =>
    seed.settle[n] && each.totals.due > 0
      ? [
          {
            id: id(6, 100 + n),
            check_id: each.id,
            shift_id: id(7, 4),
            method: 'card' as const,
            amount: each.totals.due,
            tip: Number(BigInt(each.totals.due) / 10n) as Centavos,
            created_at: T0,
            created_by: STAFF,
            device_id: id(7, 2),
          },
        ]
      : [],
  );
  return { ...draft, payments: [...payments, ...settled] };
}

/** An order a restaurant could have, as a device has it before it computes. */
export function anOrder(size: OrderSize = {}): fc.Arbitrary<Order> {
  return aSeed(size).map(build);
}

// Values at and beyond the limits --------------------------------------------------------------

const HOSTILE_QTY: unknown[] = [
  ...['0', '-1', '-0.5', '0.0000001', '0.000001', '0.0000000', '00', '999999999999.999999'],
  ...['1000000000000', '123456789012', '1234567890123', '0000000000001.5000000', '0.1234567'],
  ...['1e3', '', '1.', '.5', '+1', ' 1', '1 ', '1\n', 'NaN', '１', '1,5', null],
];
const HOSTILE_RATE: unknown[] = [
  ...['-1', '-0.0001', '-0.5', '-0.9999', '-2', '-9.9999', '9.9999', '10', '1', '0.00001'],
  ...['0.16000', '00.16', `0.16${'0'.repeat(40)}`, '0.16 ', 'x', null],
];
const HOSTILE_PERCENT: unknown[] = [
  ...['0', '0.0000', '100', '100.0000', '100.0001', '0.0001', '99.9999', '1000', '-5'],
  ...['0.00001', '33.3333', `50.${'0'.repeat(32)}`, '100.00000', '0100', '%', null],
];
const HOSTILE_CENTAVOS: unknown[] = [0, 1, -1, MAX, MAX - 1, -MAX, MAX + 1, 2 ** 52, 1.5, 1e21];
const HOSTILE_COUNT: unknown[] = [0, 1, 2, -1, MAX, 1_110_223_024_625, 1_110_223_024_626, 1.5];

type Mutation = (order: Order) => Order;

function patchLine(pickLine: number, patch: (line: OrderLine) => object): Mutation {
  return (order) => {
    const lines = order.lines ?? [];
    if (lines.length === 0) return order;
    const target = pickLine % lines.length;
    return {
      ...order,
      lines: lines.map((line, n) => (n === target ? { ...line, ...patch(line) } : line)),
    };
  };
}

function patchPayment(pickPayment: number, patch: (payment: Payment) => object): Mutation {
  return (order) => {
    const payments = order.payments ?? [];
    if (payments.length === 0) return order;
    const target = pickPayment % payments.length;
    return {
      ...order,
      payments: payments.map((payment, n) =>
        n === target ? { ...payment, ...patch(payment) } : payment,
      ),
    };
  };
}

export function aHostileDiscount(): fc.Arbitrary<unknown> {
  const base = { reason_code: 'promo', at: T0, by: STAFF };
  return fc.oneof(
    fc.constantFrom(...HOSTILE_PERCENT).map((percent) => ({ ...base, kind: 'percent', percent })),
    fc.constantFrom(...HOSTILE_CENTAVOS).map((amount) => ({ ...base, kind: 'amount', amount })),
    fc.constantFrom<unknown>(
      { ...base, kind: 'courtesy' },
      { ...base, kind: 'courtesy', percent: '10' },
      { ...base, kind: 'courtesy', amount: 100 },
      { ...base, kind: 'courtesy', percent: null, amount: null },
      { ...base, kind: 'percent', percent: '10', amount: 100 },
      { ...base, kind: 'percent' },
      { ...base, kind: 'amount', amount: 100, percent: '10' },
      { ...base, kind: 'amount' },
      { ...base, kind: 'half' },
      null,
    ),
  );
}

function aMutation(): fc.Arbitrary<Mutation> {
  const pick = fc.nat(1000);
  const centavos = fc.oneof(fc.constantFrom(...HOSTILE_CENTAVOS), fc.maxSafeNat());
  const modifier = (extra: object): object => ({
    modifiers: [{ group_id: id(4, 0), option_id: id(5, 0), name: 'Mod', ...extra }],
  });
  return fc.oneof(
    fc
      .tuple(
        pick,
        fc.oneof(
          fc.constantFrom(...HOSTILE_QTY),
          fc.bigInt({ min: 1n, max: 10n ** 18n - 1n }).map((units) => fromUnits(units, 6)),
        ),
      )
      .map(([n, qty]) => patchLine(n, () => ({ qty }))),
    fc.tuple(pick, centavos).map(([n, price]) => patchLine(n, () => ({ unit_price: price }))),
    fc
      .tuple(pick, fc.constantFrom(...HOSTILE_RATE))
      .map(([n, rate]) => patchLine(n, () => ({ tax_rate: rate }))),
    fc
      .tuple(pick, centavos, fc.constantFrom(...HOSTILE_COUNT))
      .map(([n, delta, qty]) => patchLine(n, () => modifier({ price_delta: delta, qty }))),
    fc
      .tuple(pick, fc.constantFrom(...HOSTILE_COUNT))
      .map(([n, qty]) => patchLine(n, () => modifier({ price_delta: -MAX, qty }))),
    fc.tuple(pick, aHostileDiscount()).map(([n, discount]) => patchLine(n, () => ({ discount }))),
    aHostileDiscount().map(
      (discount): Mutation =>
        (order) =>
          ({ ...order, discount }) as Order,
    ),
    fc.tuple(pick, centavos).map(([n, amount]) => patchPayment(n, () => ({ amount }))),
    fc
      .tuple(pick, fc.constantFrom(...HOSTILE_CENTAVOS))
      .map(([n, tip]) => patchPayment(n, () => ({ tip }))),
    fc
      .tuple(pick, fc.constantFrom(...HOSTILE_CENTAVOS), fc.constantFrom(...HOSTILE_CENTAVOS, null))
      .map(([n, tendered, change]) => patchPayment(n, () => ({ tendered, change }))),
    fc.tuple(pick, fc.integer({ min: 0, max: 3 })).map(([n, change]) =>
      patchPayment(n, (payment) => ({
        tendered: payment.amount + (payment.tip ?? 0) + change,
        change,
      })),
    ),
  );
}

/** An order with one to three facts at or beyond a limit of the contract. */
export function aHostileOrder(): fc.Arbitrary<Order> {
  return fc
    .tuple(
      anOrder({ minLines: 1, maxLines: 4 }),
      fc.array(aMutation(), { minLength: 1, maxLength: 3 }),
    )
    .map(([order, mutations]) => mutations.reduce((current, mutate) => mutate(current), order));
}
