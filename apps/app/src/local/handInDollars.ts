import type { Payment, Shift } from '@tamal/api-client';

/**
 * TM-2105 (proposed, recommended default "dolares"): the dollars a waiter took at the table and
 * still holds. A dollar payment's `tendered` is the dollars' peso value; she gave its change
 * from her pocket. So she hands in the dollars and her pending pesos less that value: below 0,
 * the cashier gives it back to her. The receipt the cashier records stays her pending pesos (the
 * payments' sale cash), which is what the server's `_covered_here` needs to bring the dollars;
 * the drawer then holds +pending − tendered pesos, the money that changed hands.
 */
export interface HandInUsd {
  /** US cents. */
  amount: number;
  /** What those dollars were worth in pesos when taken (centavos). */
  tendered: number;
}

export const NO_USD: HandInUsd = { amount: 0, tendered: 0 };

/** The dollars among `payments` (each a dollar payment or not). */
export function usdOfPayments(payments: Iterable<Payment | undefined>): HandInUsd {
  let amount = 0;
  let tendered = 0;
  for (const p of payments) {
    if (p?.usd == null) continue;
    amount += p.usd.amount;
    tendered += p.tendered ?? p.amount;
  }
  return amount === 0 ? NO_USD : { amount, tendered };
}

export function addUsd(a: HandInUsd, b: HandInUsd): HandInUsd {
  if (b.amount === 0) return a;
  if (a.amount === 0) return b;
  return { amount: a.amount + b.amount, tendered: a.tendered + b.tendered };
}

/**
 * What changes hands at a hand-in of `pending` pesos holding `usd`: the dollars, and the pesos
 * (above 0: she hands them too; below 0: the cashier gives them to her). Null: no dollars.
 */
export function handInMoves(
  pending: number,
  usd: HandInUsd,
): { usd: number; pesos: number } | null {
  if (usd.amount <= 0) return null;
  return { usd: usd.amount, pesos: pending - usd.tendered };
}

/**
 * The dollars a closed shift's close left with `staffId`: its listed payments
 * (`hand_ins_left[].payments`) that are dollar payments this tablet holds. They move whole with
 * the receipt that completes what the close left (`dollars.py` `_left_here`), so until then all
 * of them are still hers to hand in.
 */
export function leftUsd(
  shift: Pick<Shift, 'close'>,
  staffId: string,
  payments: ReadonlyMap<string, Payment>,
): HandInUsd {
  // TODO: #2130 a listed payment this tablet no longer holds (its orders pruned) says no dollars:
  // the close lists each payment's worth but not its dollars
  const ids = (shift.close?.hand_ins_left ?? [])
    .filter((h) => h.staff_id === staffId)
    .flatMap((h) => (h.payments ?? []).map((x) => x.payment_id));
  return usdOfPayments(ids.map((one) => payments.get(one)));
}
