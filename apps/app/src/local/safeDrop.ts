import type { CashMovement, Centavos } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import { SAFE_DROP_REASON } from '@tamal/tickets';

/**
 * #1656 (proposed, recommended default "retiro-fuerte", waiter loop r19): cash drops to the safe,
 * the server's `tamal_pos_core.safe_drop` (shared corte vectors). A drop is a `withdrawal` with
 * the reason `SAFE_DROP_REASON` (Caja's "Retiro a caja fuerte"): it leaves the drawer as any
 * withdrawal (`shiftRules.movementEffect`), so "Debía haber" and Caja's "Efectivo en caja ahora"
 * fall by it alike.
 */
export function isSafeDrop(movement: Pick<CashMovement, 'kind' | 'reason_code'>): boolean {
  return movement.kind === 'withdrawal' && movement.reason_code === SAFE_DROP_REASON;
}

/**
 * What the drawer of `shiftId` took to the safe (`ShiftReport.safe_drops`): each of its drops,
 * whatever its flags, less what its corrections gave back (a correction's amount is its signed
 * effect on the drawer), never below 0 each; it stops at the money cap like the server's.
 */
export function safeDropsOf(shiftId: string, movements: readonly CashMovement[]): Centavos {
  const ours = movements.filter((m) => m.shift_id === shiftId);
  const standing = new Map<string, bigint>();
  for (const m of ours) if (isSafeDrop(m)) standing.set(m.id, BigInt(m.amount));
  for (const m of ours) {
    const target = m.kind === 'correction' ? m.corrects_id : null;
    const left = target == null ? undefined : standing.get(target);
    if (target != null && left !== undefined) standing.set(target, left - BigInt(m.amount));
  }
  const cap = BigInt(Number.MAX_SAFE_INTEGER);
  return cappedSum(
    [...standing.values()].map((v) => Number(v < 0n ? 0n : v > cap ? cap : v) as Centavos),
  );
}

/** The quick amounts Caja offers for a drop: $500, $1,000 and $2,000. */
export const DROP_CHIPS = [50000, 100000, 200000] as const;

/**
 * What Caja's "Retiro a caja fuerte" offers to tap (#1656): the quick amounts, then "Todo menos
 * fondo" (`rest`): the cash in the drawer now less the shift's float, offered only when that is
 * above 0. `cashNow` is the desk's `expected` (null: past the money cap, no such chip).
 */
export function dropChoices(
  cashNow: Centavos | null,
  float: Centavos,
): { amount: number; rest: boolean }[] {
  const chips = DROP_CHIPS.map((amount) => ({ amount, rest: false }));
  const rest = cashNow === null ? 0 : cashNow - float;
  return rest > 0 ? [...chips, { amount: rest, rest: true }] : chips;
}

/**
 * On a corte with drops, how far `expectedCash` (the corte's "Debía haber", the drops in it) is
 * below 0 (`ShiftReport.safe_drops_over`): more cash left than the drawer held, by a drop or by
 * any other cash out; it blames no one movement. 0 with no drop. `safe_drop.py` is the same rule.
 */
export function safeDropsOver(safeDrops: Centavos, expectedCash: Centavos): Centavos {
  if (safeDrops <= 0 || expectedCash >= 0) return 0 as Centavos;
  return -Number(expectedCash) as Centavos;
}
