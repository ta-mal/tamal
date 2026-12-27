import type { CashMovement } from '@tamal/api-client';

/** Why a correction does not count in its drawer (`uncountedCorrections`). */
export type Uncounted = 'payout' | 'elsewhere';

/**
 * #1758 (proposed, "pago-sin-corregir"), #1760 (proposed, recommended default "corrige-su-cajon"):
 * the corrections among `movements` (one drawer's own, the ones the server stored) that do not
 * count in that drawer, and why. "payout": the chain of corrections reaches a tip payout among
 * them, or a correction the server marked `tip_amount_mismatch` (it held the payout, in whatever
 * shift). "elsewhere": it reaches a movement not among them (another drawer's, not here yet,
 * never sent or refused), or loops. A tablet writes a correction in its movement's own shift and
 * never of a payout (`correctMovement`), so neither is a tablet's: each counts nowhere, read from
 * the drawer's own movements alone, so any order of arrival ends the same. Every other correction
 * counts. The server's `correction_chain.uncounted_corrections` (shared vectors
 * `packages/pos-core/tests/vectors/uncounted_corrections.json`).
 */
export function uncountedCorrections(
  movements: readonly Pick<CashMovement, 'id' | 'kind' | 'corrects_id' | 'flags'>[],
): Map<string, Uncounted> {
  const byId = new Map(movements.map((m) => [m.id, m]));
  const known = new Map<string, Uncounted | null>();
  for (const start of byId.values()) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let at = byId.get(start.id);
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
