import type { CashMovement, Centavos, Payment, Shift } from '@tamal/api-client';
import { isLeftReceipt } from './correctionNeeds';
import { leftCompleted } from './dollars';
import { atTable, crossStands, handInWorth } from './handIn';
import { type HandInUsd, NO_USD, usdOfPayments } from './handInDollars';
import { chainFixes } from './uncountedCorrections';

/**
 * TM-2100 (proposed, recommended default, waiter loop r114): what a waiter handed in today, read
 * from the cashier's receipts (the `cash_in` movements that name her, `from_staff_id`) the device
 * already holds, so Mi turno keeps a past-tense line once the "ENTREGA" card is gone. Money stays
 * in centavos; the screen formats it once. A receipt is as Caja shows it: its amount with the
 * corrections of its own drawer applied (`chainFixes`), and one corrected to nothing leaves no line.
 */
export interface HandedIn {
  /** The receipt's movement id. */
  id: string;
  amount: Centavos;
  /** The receiving cashier's first name; null when the device does not know who. */
  cashier: string | null;
  /** When the receipt was made (`created_at`). */
  at: string;
  /**
   * TM-2105: the dollars the receipt took (its named dollar payments, when it reached what they
   * are worth, as the server's `_covered_here`): she handed those, not `amount` in pesos.
   */
  usd?: HandInUsd;
}

export interface HandedInInput {
  /** The movements the server did not refuse. */
  movements: readonly CashMovement[];
  staffId: string;
  staffNames?: ReadonlyMap<string, string> | undefined;
  today: string | null;
  dayOf?: ((instant: string) => string | null) | undefined;
  /** TM-2105: the payments the device holds, by id, to find a receipt's dollars. */
  payments?: ReadonlyMap<string, Payment>;
  /** TM-2105: the shifts the device holds: a closed one may have left her dollars. */
  shifts?: readonly Shift[];
}

/**
 * The dollars a receipt naming payments took of `staffId`'s: all it names, once its amount with
 * every correction of its chain (`amount`, held ones too) reached their worth (`_covered_here`).
 */
function usdTaken(
  receipt: CashMovement,
  amount: number,
  staffId: string,
  payments: ReadonlyMap<string, Payment>,
): HandInUsd {
  // TODO: #2130 a named payment this tablet no longer holds (its order pruned) says no dollars:
  // the receipt names it by id only
  const named = (receipt.covers_payment_ids ?? [])
    .map((one) => payments.get(one))
    .filter((p): p is Payment => p !== undefined && atTable(p) && p.created_by === staffId);
  const worth = named.reduce((sum, p) => sum + handInWorth(p), 0);
  return amount >= worth ? usdOfPayments(named) : NO_USD;
}

const firstName = (name: string | undefined): string | null => {
  const first = name?.trim().split(/\s+/)[0];
  return first === undefined || first === '' ? null : first;
};

export function handedInOf(input: HandedInInput): HandedIn[] {
  const { staffId, today, dayOf } = input;
  if (today === null || dayOf === undefined) return [];
  // corrections count in the drawer of their receipt, as Caja's ledger reads them
  const byShift = new Map<string, CashMovement[]>();
  for (const m of input.movements) byShift.set(m.shift_id, [...(byShift.get(m.shift_id) ?? []), m]);
  // a receipt of another shift's cash is corrected only by corrections the server did not hold
  // (`crossStands`, as `tableCash` and `receivedAfterClose` read them); a drawer's own as Caja does
  const fixes = new Map<string, number>();
  const heldFixes = new Map<string, number>();
  for (const own of byShift.values()) {
    for (const [movement, sum] of chainFixes(own)) fixes.set(movement, sum);
    for (const [movement, sum] of chainFixes(own, crossStands)) heldFixes.set(movement, sum);
  }
  const fixOf = (m: CashMovement) => (m.from_shift_id == null ? fixes : heldFixes).get(m.id) ?? 0;
  // TM-2105: a left receipt (it names no payments) brings the dollars a close left with her when
  // it completes what that close left (`leftCompleted`, the corte's rule)
  const payments = input.payments ?? new Map<string, Payment>();
  const lefts = leftCompleted(input.movements, input.shifts ?? [], payments);
  const usdOf = (m: CashMovement): HandInUsd => {
    if (input.payments === undefined) return NO_USD;
    if (isLeftReceipt(m)) return usdOfPayments(lefts.get(m.id)?.payments ?? []);
    return usdTaken(m, Math.max(0, m.amount + (fixes.get(m.id) ?? 0)), staffId, payments);
  };
  return input.movements
    .filter(
      (m) =>
        m.kind === 'cash_in' &&
        m.from_staff_id === staffId &&
        // a receipt of another shift's cash that the server held counts for nothing
        (m.from_shift_id == null || crossStands(m)) &&
        dayOf(m.created_at) === today,
    )
    .map((m): HandedIn => {
      const amount = Math.max(0, m.amount + fixOf(m));
      const usd = usdOf(m);
      return {
        id: m.id,
        amount: amount as Centavos,
        cashier: firstName(input.staffNames?.get(m.created_by)),
        at: m.created_at,
        ...(usd.amount > 0 ? { usd } : {}),
      };
    })
    .filter((h) => h.amount > 0)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : 1));
}
