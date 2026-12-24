import type { CashMovement, Centavos, HandIn, Payment } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';

/**
 * #1449 (proposed, recommended default "entrega-caja"): cash a waiter took at the table belongs to
 * the cashier's open shift once she hands it over. Until then it is in no drawer count (so in no
 * shortage); the cashier's "Recibir" is a `cash_in` that names her (`from_staff_id`), and that
 * moves it into the count. The server's rules: `tamal_pos_core.shifts` (`at_table`,
 * `received_from`).
 */

/** Cash a waiter took at the table and has not handed over: not in the drawer's count. */
export function atTable(payment: Pick<Payment, 'method' | 'at_table'>): boolean {
  return payment.method === 'cash' && payment.at_table === true;
}

/**
 * What the shift's cashier received from each person: the `cash_in` movements that name her plus
 * the corrections that point at them, never below 0 per person (`received_from`).
 */
export function receivedFrom(
  shiftId: string,
  movements: readonly CashMovement[],
): Map<string, number> {
  const mine = movements.filter((m) => m.shift_id === shiftId);
  const fixes = new Map<string, number>();
  for (const m of mine) {
    if (m.kind === 'correction' && m.corrects_id != null) {
      fixes.set(m.corrects_id, (fixes.get(m.corrects_id) ?? 0) + m.amount);
    }
  }
  const got = new Map<string, number>();
  for (const m of mine) {
    if (m.kind === 'cash_in' && m.from_staff_id != null) {
      got.set(m.from_staff_id, (got.get(m.from_staff_id) ?? 0) + m.amount + (fixes.get(m.id) ?? 0));
    }
  }
  for (const [who, amount] of got) got.set(who, Math.max(0, amount));
  return got;
}

/** One waiter's cash at the table, in the shift's money, and what is still to hand over. */
export interface PendingHandIn {
  staffId: string;
  /** Cash and tips she took at the table (the counted, live payments). */
  collected: Centavos;
  received: Centavos;
  /** `collected - received`, never below 0: what the cashier can receive now ("Recibir"). */
  pending: Centavos;
}

/**
 * Each waiter's cash at the table in `payments` (the shift's counted payments) against what the
 * cashier received from her, by person id as text (the order of the server's `hand_ins`). Sums
 * are exact up to the money cap, which `cappedSum` keeps.
 */
export function pendingHandIns(
  shiftId: string,
  payments: readonly Payment[],
  movements: readonly CashMovement[],
): PendingHandIn[] {
  const rows = new Map<string, Payment[]>();
  for (const p of payments) {
    if (atTable(p)) rows.set(p.created_by, [...(rows.get(p.created_by) ?? []), p]);
  }
  const got = receivedFrom(shiftId, movements);
  return [...rows.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([staffId, mine]) => {
      const collected = cappedSum(mine.flatMap((p) => [p.amount, p.tip ?? (0 as Centavos)]));
      const received = (got.get(staffId) ?? 0) as Centavos;
      return {
        staffId,
        collected,
        received,
        pending: Math.max(0, collected - received) as Centavos,
      };
    });
}

/** What a hand-in line still has to hand over: its cash and tips less what was received. */
export function stillToHandOver(hand: Pick<HandIn, 'amount' | 'tips' | 'received'>): Centavos {
  return Math.max(0, hand.amount + hand.tips - (hand.received ?? 0)) as Centavos;
}

/**
 * What the cashier received from a person above what she took at the table (live payments): she
 * took it back, as when a payment is refunded after "Recibir". That cash left the drawer with
 * the refund, so it is in no expected cash (`received_excess`).
 */
export function receivedExcess(
  shiftId: string,
  payments: readonly Payment[],
  movements: readonly CashMovement[],
): Centavos {
  const taken = new Map<string, number>();
  for (const p of payments) {
    if (atTable(p))
      taken.set(p.created_by, (taken.get(p.created_by) ?? 0) + p.amount + (p.tip ?? 0));
  }
  let excess = 0;
  for (const [who, got] of receivedFrom(shiftId, movements)) {
    excess += Math.max(0, got - (taken.get(who) ?? 0));
  }
  return excess as Centavos;
}

/** `receivedExcess` as the signed effect on the expected cash (never above 0). */
export function receivedTakenBack(
  shiftId: string,
  payments: readonly Payment[],
  movements: readonly CashMovement[],
): Centavos {
  return (0 - receivedExcess(shiftId, payments, movements)) as Centavos;
}
