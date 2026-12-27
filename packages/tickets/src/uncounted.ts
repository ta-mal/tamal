import type { CashMovement } from '@tamal/api-client';

/** Why a correction is not in "Debía haber" (`uncountedCorrections`). */
export type Uncounted = 'payout' | 'elsewhere';

/**
 * #1758 (proposed, "pago-sin-corregir"), #1760 (proposed, recommended default "corrige-su-cajon"):
 * the corrections among `movements` (the corte's own shift's, all of them) that are not in
 * "Debía haber", and why: "payout" when the chain of corrections reaches a tip payout among them
 * or a correction the server marked `tip_amount_mismatch`; "elsewhere" when it reaches a
 * movement not among them, or loops. The server's `correction_chain.uncounted_corrections`, the
 * app's `uncountedCorrections` (shared vectors
 * `packages/pos-core/tests/vectors/uncounted_corrections.json`).
 */
export function uncountedCorrections(movements: readonly CashMovement[]): Map<string, Uncounted> {
  const byId = new Map(movements.map((m) => [m.id, m]));
  const known = new Map<string, Uncounted | null>();
  for (const start of movements) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let at: CashMovement | undefined = start;
    let answer: Uncounted | null = null;
    while (at?.kind === 'correction') {
      const settled = known.get(at.id);
      if (settled !== undefined) {
        answer = settled;
        break;
      }
      if (onPath.has(at.id)) {
        answer = 'elsewhere'; // a loop of forged corrections corrects nothing
        break;
      }
      path.push(at.id);
      onPath.add(at.id);
      if ((at.flags ?? []).includes('tip_amount_mismatch')) {
        answer = 'payout';
        break;
      }
      at = at.corrects_id == null ? undefined : byId.get(at.corrects_id);
      if (at === undefined) answer = 'elsewhere';
      else if (at.kind === 'tip_payout') {
        answer = 'payout';
        break;
      }
    }
    for (const id of path) known.set(id, answer);
  }
  const out = new Map<string, Uncounted>();
  for (const [id, why] of known) if (why !== null) out.set(id, why);
  return out;
}
