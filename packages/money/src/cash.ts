/**
 * The sums a cash drawer needs, for the client only: the server works its own out again from
 * the documents (the shift report), so `money.py` has no twin of these. They are here, and not
 * in the code that saves a payment or closes a shift, because no amount is ever added or
 * subtracted outside this package. Exact like the rest: integers in, `bigint` in between, and
 * a `MoneyError` instead of an amount the contract cannot carry.
 */
import type { Centavos, DenominationCount } from '@tamal/api-client';
import { carried, integer, MAX_CENTAVOS, MONEY_LIMITS, MoneyError, sum } from './exact';

const MAX_COUNT = BigInt(MONEY_LIMITS.maxCount);

/** The sum of some amounts. Nothing gives 0. */
export function sumCentavos(amounts: Iterable<Centavos>): Centavos {
  const exact: bigint[] = [];
  for (const amount of amounts) exact.push(integer(amount, 'amount'));
  return carried(sum(exact), 'the sum') as Centavos;
}

/** #1028: an amount with its sign turned (0 stays 0, never -0), exact like the sums. */
export function negateCentavos(amount: Centavos): Centavos {
  return carried(-integer(amount, 'amount'), 'the amount') as Centavos;
}

/**
 * #970: the sum of some amounts that stops at the contract's limit, above and below, like the
 * server's corte (`MAX_CENTS`): a value at the limit reads "at least this much". For a report
 * that must still show something when payments each inside the limit sum past it; never throws
 * for a sum, only for an amount that is not whole or outside the limit.
 */
export function cappedSum(amounts: Iterable<Centavos>): Centavos {
  const exact: bigint[] = [];
  for (const amount of amounts) exact.push(integer(amount, 'amount'));
  const total = sum(exact);
  const stopped =
    total > MAX_CENTAVOS ? MAX_CENTAVOS : total < -MAX_CENTAVOS ? -MAX_CENTAVOS : total;
  return Number(stopped) as Centavos;
}

/**
 * #1787: what a payment charged: the amount it put on the bill and its tip (a card's slip says
 * this figure). Capped like the corte's sums, so a screen never throws for it.
 */
export function chargedOf(payment: { amount: Centavos; tip?: Centavos | null }): Centavos {
  return cappedSum([payment.amount, payment.tip ?? (0 as Centavos)]);
}

/** #1787: a closed bill after its dish refunds. */
export interface BillAfterRefunds {
  /** What the refunds gave back of the bill (their stored `amount`s; tips are not the bill's). */
  refunded: Centavos;
  /** The bill's total less that: what it is worth now. Below 0 only for an over-refund. */
  now: Centavos;
}

/**
 * #1787: what a closed bill's dish refunds gave back and what the bill is worth now, or null
 * when there is none. `refunds` are the stored amounts of every refund the order holds, over ones
 * included, as the server's corte counts them (`dish_refunds`): an over-refund shows as it is.
 */
export function billAfterRefunds(
  total: Centavos,
  refunds: Iterable<Centavos>,
): BillAfterRefunds | null {
  const amounts = [...refunds];
  if (amounts.length === 0) return null;
  const refunded = cappedSum(amounts);
  return { refunded, now: cappedSum([total, negateCentavos(refunded)]) };
}

/** What a cash payment is made of: what was applied to the check, the tip, what was handed over. */
export interface CashTendered {
  amount: Centavos;
  /** 0 when left out. */
  tip?: Centavos;
  tendered: Centavos;
}

/**
 * The change to give back: `tendered - amount - tip` (money rule 13). A `MoneyError` when the
 * cash handed over does not cover the amount and the tip.
 */
export function changeDue(cash: CashTendered): Centavos {
  const change =
    integer(cash.tendered, 'tendered', 1n) -
    integer(cash.amount, 'amount', 1n) -
    integer(cash.tip ?? 0, 'tip', 0n);
  if (change < 0n) throw new MoneyError('the cash handed over does not cover the amount and tip');
  return carried(change, 'the change', 0n) as Centavos;
}

/**
 * What the cashier counted: each denomination times how many of it. How many is a count of
 * the contract: from 0 to 9,999.
 */
export function countedCash(counted: readonly DenominationCount[]): Centavos {
  const total = sum(
    counted.map(
      (each) =>
        integer(each.denomination, 'denomination', 1n) *
        integer(each.count, 'count', 0n, MAX_COUNT),
    ),
  );
  return carried(total, 'the counted cash', 0n) as Centavos;
}

/** `counted - expected`: above 0 there is cash left over, below 0 some is missing. */
export function cashDifference(counted: Centavos, expected: Centavos): Centavos {
  const difference = integer(counted, 'counted', 0n) - integer(expected, 'expected');
  return carried(difference, 'the difference') as Centavos;
}
