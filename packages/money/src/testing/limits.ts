/**
 * Random orders at the limits of the contract, for `differential.test.ts`.
 *
 * - `anOrderBeyondALimit()`: a valid order with one fact the contract refuses wherever it
 *   appears (a negative tax rate, a number where a decimal string belongs, a count of 10,000).
 *   Both implementations must refuse it.
 * - `anOrderAtItsLimits()`: a valid order with facts exactly at a limit (the largest
 *   quantity, a rate of 9.9999, a unit price of 2^53 - 1). Both must compute it, to the same
 *   centavo.
 * - `anOrderOfAnySize()`: every fact is valid and the amounts may or may not fit in
 *   2^53 - 1 centavos. Both must compute it, or both must refuse it.
 */
import type { Order, Payment } from '@tamal/api-client';
import fc from 'fast-check';
import { anOrder, fromUnits } from './arbitraries';
import { id, STAFF, T0 } from './build';

const MAX = Number.MAX_SAFE_INTEGER;
const LARGEST_QTY = '999999999999.999999';

type Mutation = (order: Order) => Order;

/** The orders the mutations start from always have a line and a payment to change. */
const BASE = anOrder({ minLines: 1, maxLines: 4, minPayments: 1 });

function onLine(pick: number, patch: object): Mutation {
  return (order) => {
    const lines = order.lines ?? [];
    const target = pick % lines.length;
    return {
      ...order,
      lines: lines.map((line, n) => (n === target ? { ...line, ...patch } : line)),
    };
  };
}

function onPayment(pick: number, patch: (payment: Payment) => object): Mutation {
  return (order) => {
    const payments = order.payments ?? [];
    const target = pick % payments.length;
    return {
      ...order,
      payments: payments.map((payment, n) =>
        n === target ? { ...payment, ...patch(payment) } : payment,
      ),
    };
  };
}

function onCheck(pick: number, seq: unknown): Mutation {
  return (order) => {
    const target = pick % order.checks.length;
    return {
      ...order,
      checks: order.checks.map((check, n) =>
        n === target ? { ...check, seq: seq as number } : check,
      ),
    };
  };
}

function onOrder(patch: object): Mutation {
  return (order) => ({ ...order, ...patch });
}

function modifier(priceDelta: unknown, qty?: unknown): object {
  return {
    group_id: id(4, 0),
    option_id: id(5, 0),
    name: 'Mod',
    price_delta: priceDelta,
    ...(qty === undefined ? {} : { qty }),
  };
}

const from = <T>(...values: T[]): fc.Arbitrary<T> => fc.constantFrom(...values);
const pick = fc.nat(1000);
const DISCOUNT = { reason_code: 'promo', at: T0, by: STAFF };

// Beyond a limit: refused wherever it appears ---------------------------------------------------

/** Not a decimal string of the contract, for any decimal. */
const NOT_A_DECIMAL: unknown[] = [
  ...['1e3', '', '1.', '.5', '+1', ' 1', '1 ', '1\n', 'NaN', '１', '1,5', 'x'],
  // a JSON number, a boolean, nothing
  ...[2, 1.5, 0, true, null],
];
const BROKEN_QTY: unknown[] = [
  ...['0', '0.000', '-0', '-1', '-0.5', '0.0000001', '0.1234567'],
  ...['1000000000000', '1234567890123'],
];
const BROKEN_RATE: unknown[] = [
  ...['-0.0001', '-0.5', '-0.9999', '-1', '-2', '-9.9999', '10', '0.00001', '0.16 '],
  ...[0.16, 1],
];
const BROKEN_PERCENT: unknown[] = [
  '0',
  '0.0000',
  '-0',
  '100.0001',
  '101',
  '1000',
  '-5',
  '0.00001',
  '%',
  10,
];
/** Not an amount of centavos: beyond 2^53 - 1, or not a whole number. */
const NOT_CENTAVOS: unknown[] = [MAX + 1, -(MAX + 1), 1e21, 1.5, '100', true, null];
/** Not a count: 1 to 9,999, a whole number. */
const NOT_A_COUNT: unknown[] = [0, -1, 10_000, MAX, MAX + 1, 1.5, '2', true, null];

/** A discount the contract refuses, on a line or on the order. */
export function aBrokenDiscount(): fc.Arbitrary<unknown> {
  return fc.oneof(
    from(...BROKEN_PERCENT, ...NOT_A_DECIMAL).map((percent) => ({
      ...DISCOUNT,
      kind: 'percent',
      percent,
    })),
    from(...NOT_CENTAVOS, 0, -1).map((amount) => ({ ...DISCOUNT, kind: 'amount', amount })),
    // #1744: a courtesy's `qty` is a count; no other kind carries one
    from(...NOT_A_COUNT.filter((qty) => qty !== null)).map((qty) => ({
      ...DISCOUNT,
      kind: 'courtesy',
      qty,
    })),
    from<unknown>(
      { ...DISCOUNT, kind: 'percent', percent: '10', qty: 1 },
      { ...DISCOUNT, kind: 'amount', amount: 100, qty: 1 },
      { ...DISCOUNT, kind: 'courtesy', percent: '10' },
      { ...DISCOUNT, kind: 'courtesy', amount: 100 },
      { ...DISCOUNT, kind: 'percent', percent: '10', amount: 100 },
      { ...DISCOUNT, kind: 'percent' },
      { ...DISCOUNT, kind: 'amount', amount: 100, percent: '10' },
      { ...DISCOUNT, kind: 'amount' },
      { ...DISCOUNT, kind: 'half' },
    ),
  );
}

function aBreak(): fc.Arbitrary<Mutation> {
  const onSomeLine = (patch: fc.Arbitrary<object>): fc.Arbitrary<Mutation> =>
    fc.tuple(pick, patch).map(([n, fields]) => onLine(n, fields));
  const onSomePayment = (
    patch: fc.Arbitrary<(payment: Payment) => object>,
  ): fc.Arbitrary<Mutation> => fc.tuple(pick, patch).map(([n, change]) => onPayment(n, change));
  const fixed = (fields: object) => () => fields;

  return fc.oneof(
    // a line: its quantity, its price, its rate
    onSomeLine(from(...BROKEN_QTY, ...NOT_A_DECIMAL).map((qty) => ({ qty }))),
    onSomeLine(from(...NOT_CENTAVOS, -1).map((price) => ({ price }))),
    onSomeLine(from(...BROKEN_RATE, ...NOT_A_DECIMAL).map((rate) => ({ tax_rate: rate }))),
    // its modifiers: each field, and the unit price they add up to
    onSomeLine(from(...NOT_A_COUNT).map((qty) => ({ modifiers: [modifier(100, qty)] }))),
    onSomeLine(from(...NOT_CENTAVOS).map((delta) => ({ modifiers: [modifier(delta)] }))),
    onSomeLine(
      from<object>(
        { price: MAX, modifiers: [modifier(1)] },
        { price: 1, modifiers: [modifier(MAX)] },
        { price: 0, modifiers: [modifier(-MAX, 2)] },
        { price: 0, modifiers: [modifier(-MAX), modifier(-1)] },
        { price: 0, modifiers: [modifier(10 ** 12, 9999)] },
        // the line that used to overflow the 28 digits of the server's arithmetic
        { price: 0, modifiers: [modifier(-MAX, 1_110_223_024_626)] },
        { modifiers: null },
      ),
    ),
    // discounts
    onSomeLine(aBrokenDiscount().map((discount) => ({ discount }))),
    aBrokenDiscount().map((discount) => onOrder({ discount })),
    // payments
    onSomePayment(from(...NOT_CENTAVOS, -1).map((amount) => fixed({ amount }))),
    // TM-2043: an amount of 0 is only a tip-only payment's, with a tip above 0
    onSomePayment(fc.constant(fixed({ amount: 0, tip: 0, tendered: null, change: null }))),
    onSomePayment(from(...NOT_CENTAVOS, -1).map((tip) => fixed({ tip }))),
    onSomePayment(from<unknown>(0, -1, MAX + 1, 1.5).map((tendered) => fixed({ tendered }))),
    onSomePayment(from<unknown>(-1, MAX + 1, 1.5).map((change) => fixed({ change }))),
    onSomePayment(
      fc.constant((payment: Payment) => ({
        // one centavo more than amount + tip + change
        tendered: payment.amount + (payment.tip ?? 0) + (payment.change ?? 0) + 1,
      })),
    ),
    // checks and the order
    fc.tuple(pick, from(...NOT_A_COUNT)).map(([n, seq]) => onCheck(n, seq)),
    from<object>(
      { split_mode: 'half' },
      { split_mode: null },
      { lines: null },
      { payments: null },
    ).map(onOrder),
  );
}

// Exactly at a limit: still valid ---------------------------------------------------------------

/** A discount exactly at a limit of the contract, or written in an unusual but valid way. */
export function aDiscountAtALimit(): fc.Arbitrary<unknown> {
  const percents = ['100', '100.0000', '100.00000', '0100', '0.0001', '99.9999', '33.3333'];
  return fc.oneof(
    from(...percents, `50.${'0'.repeat(32)}`).map((percent) => ({
      ...DISCOUNT,
      kind: 'percent',
      percent,
    })),
    from(1, MAX).map((amount) => ({ ...DISCOUNT, kind: 'amount', amount })),
    from<unknown>(
      { ...DISCOUNT, kind: 'courtesy' },
      { ...DISCOUNT, kind: 'courtesy', percent: null, amount: null },
      { ...DISCOUNT, kind: 'courtesy', qty: 1 },
      { ...DISCOUNT, kind: 'courtesy', qty: 9999 },
      { ...DISCOUNT, kind: 'courtesy', qty: null },
      { ...DISCOUNT, kind: 'amount', amount: 500, percent: null },
      null,
    ),
  );
}

function aStretch(): fc.Arbitrary<Mutation> {
  // What a line costs is set whole (quantity, price and modifiers), so that two stretches of
  // one line cannot add up to something beyond a limit.
  const pricing = from<object>(
    { qty: LARGEST_QTY, price: 1, modifiers: [] },
    { qty: '123456789012', price: 1, modifiers: [] },
    { qty: '000000000001.5000000', price: 1000, modifiers: [] },
    { qty: '0.000001', price: MAX, modifiers: [] },
    { qty: '0.000001', price: 0, modifiers: [modifier(MAX)] },
    { qty: '1', price: 0, modifiers: [modifier(-MAX)] },
    { qty: LARGEST_QTY, price: MAX, modifiers: [modifier(-MAX), modifier(-MAX, 1)] },
    { qty: '2', price: 100, modifiers: [modifier(5, 9999)] },
    { qty: '1', price: 100, modifiers: [modifier(0, 9999), modifier(-100)] },
  );
  const rates = ['0', '-0', '-0.0000', '9.9999', '0.16000', '00.16', `0.16${'0'.repeat(40)}`];
  return fc.oneof(
    fc.tuple(pick, pricing).map(([n, fields]) => onLine(n, fields)),
    fc.tuple(pick, from(...rates)).map(([n, rate]) => onLine(n, { tax_rate: rate })),
    fc.tuple(pick, aDiscountAtALimit()).map(([n, discount]) => onLine(n, { discount })),
    aDiscountAtALimit().map((discount) => onOrder({ discount })),
    fc.tuple(pick, fc.integer({ min: 0, max: 3 })).map(([n, change]) =>
      onPayment(n, (payment) => ({
        tendered: payment.amount + (payment.tip ?? 0) + change,
        change,
      })),
    ),
    pick.map((n) => onPayment(n, (payment) => ({ tip: 0, tendered: payment.amount, change: 0 }))),
    pick.map((n) => onPayment(n, () => ({ tendered: null, change: null }))),
    // the last check gets the largest number a check can have
    fc.constant<Mutation>((order) => {
      const last = order.checks.reduce((a, b) => (b.seq > a.seq ? b : a));
      return {
        ...order,
        checks: order.checks.map((each) => (each === last ? { ...each, seq: 9999 } : each)),
      };
    }),
  );
}

// Valid facts, amounts of any size --------------------------------------------------------------

function aSwell(): fc.Arbitrary<Mutation> {
  const anyQty = fc.bigInt({ min: 1n, max: 10n ** 18n - 1n }).map((units) => fromUnits(units, 6));
  const amount = fc
    .oneof(fc.maxSafeNat(), fc.integer({ min: 1, max: 10 ** 12 }))
    .map((n) => n || 1);
  return fc.oneof(
    fc
      .tuple(pick, anyQty, fc.maxSafeNat())
      .map(([n, qty, price]) => onLine(n, { qty, price, modifiers: [] })),
    fc
      .tuple(pick, fc.maxSafeNat(), fc.integer({ min: 1, max: 9999 }))
      .map(([n, price, times]) => onLine(n, { price, modifiers: [modifier(-1, times)] })),
    fc
      .tuple(pick, amount, fc.maxSafeNat())
      .map(([n, paid, tip]) =>
        onPayment(n, () => ({ amount: paid, tip, tendered: null, change: null })),
      ),
    amount.map((off) => onOrder({ discount: { ...DISCOUNT, kind: 'amount', amount: off } })),
  );
}

function mutated(mutations: fc.Arbitrary<Mutation[]>): fc.Arbitrary<Order> {
  return fc
    .tuple(BASE, mutations)
    .map(([order, all]) => all.reduce((doc, change) => change(doc), order));
}

/** A valid order with one fact the contract refuses. Both implementations must refuse it. */
export function anOrderBeyondALimit(): fc.Arbitrary<Order> {
  return mutated(
    fc
      .tuple(fc.array(aStretch(), { maxLength: 2 }), aBreak())
      .map(([stretches, broken]) => [...stretches, broken]),
  );
}

/** A valid order with facts exactly at a limit of the contract. Both must compute it. */
export function anOrderAtItsLimits(): fc.Arbitrary<Order> {
  return mutated(fc.array(aStretch(), { minLength: 1, maxLength: 3 }));
}

/** Valid facts, and amounts that may not fit in 2^53 - 1 centavos. Both agree either way. */
export function anOrderOfAnySize(): fc.Arbitrary<Order> {
  return mutated(fc.array(aSwell(), { minLength: 1, maxLength: 2 }));
}
