import type { CashMovement, Centavos } from '@tamal/api-client';

/**
 * TM-2278 (proposed, recommended default "salida-aviso", waiter loop r156): the Salidas the corte
 * marks (`ShiftReport.over_drawer_cash_outs`), by Retiro's rule (#1656, `safeDrop.ts`); the
 * server's `tamal_pos_core.over_drawer` (shared corte vectors). On a corte whose `expectedCash`
 * ("Debía haber") is below 0, each `cash_out` of `shiftId`, whatever its flags, whose amount less
 * what its corrections gave back (a correction's amount is its signed effect on the drawer) is at
 * least how far it is below 0: the drawer would not be below 0 without it. None while
 * `expectedCash` is 0 or more. By id, as the server sorts them (lowercase text order).
 */
export function overDrawerCashOuts(
  shiftId: string,
  movements: readonly CashMovement[],
  expectedCash: Centavos,
): string[] {
  if (expectedCash >= 0) return [];
  const ours = movements.filter((m) => m.shift_id === shiftId);
  const standing = new Map<string, bigint>();
  for (const m of ours) if (m.kind === 'cash_out') standing.set(m.id, BigInt(m.amount));
  // TODO: #2286 follow a chain of corrections, as "Debía haber" does (`uncountedCorrections`)
  for (const m of ours) {
    const target = m.kind === 'correction' ? m.corrects_id : null;
    const left = target == null ? undefined : standing.get(target);
    if (target != null && left !== undefined) standing.set(target, left - BigInt(m.amount));
  }
  const below = -BigInt(expectedCash);
  const key = (id: string) => id.toLowerCase();
  return [...standing]
    .filter(([, amount]) => amount >= below)
    .map(([id]) => id)
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}
