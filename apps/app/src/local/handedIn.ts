import type { CashMovement, Centavos } from '@tamal/api-client';
import { crossStands } from './handIn';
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
}

export interface HandedInInput {
  /** The movements the server did not refuse. */
  movements: readonly CashMovement[];
  staffId: string;
  staffNames?: ReadonlyMap<string, string> | undefined;
  today: string | null;
  dayOf?: ((instant: string) => string | null) | undefined;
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
  return input.movements
    .filter(
      (m) =>
        m.kind === 'cash_in' &&
        m.from_staff_id === staffId &&
        // a receipt of another shift's cash that the server held counts for nothing
        (m.from_shift_id == null || crossStands(m)) &&
        dayOf(m.created_at) === today,
    )
    .map((m) => ({
      id: m.id,
      amount: Math.max(0, m.amount + fixOf(m)) as Centavos,
      cashier: firstName(input.staffNames?.get(m.created_by)),
      at: m.created_at,
    }))
    .filter((h) => h.amount > 0)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : 1));
}
