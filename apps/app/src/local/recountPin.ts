import type { PosStaff, Shift } from '@tamal/api-client';
import { firstCount } from '@tamal/tickets';

/**
 * #175 (proposed, recommended default "recontar-pin"; design 08 section 6.2): the person who
 * closed a shift saw "Debía haber" and the difference, so their new count needs someone else who
 * may reopen (`pos.reopen`: a manager, an owner or an admin) to type their PIN. A manager
 * counting their own shift is its closer too. A manager counting another person's shift needs no
 * second PIN. The server's `tamal_pos_core.recount_pin` is the same rule; both are tested against
 * `packages/api-contracts/vectors/recount_pin.json`.
 */
export { firstCount };

export const RECOUNT_APPROVER = 'pos.reopen';

export type RecountApproval = 'not_needed' | 'approved' | 'missing' | 'not_allowed';

/** Only the closer, who saw the result of their own count, needs a manager's PIN. */
export function recountNeedsManager(recounter: string, closer: string): boolean {
  return recounter === closer;
}

/** How the server takes a recount by `recounter` of a shift `closer` closed, allowed by `approver`. */
export function recountApproval(
  recounter: string,
  closer: string,
  approver: { id: string; permissions: readonly string[] } | null,
): RecountApproval {
  if (!recountNeedsManager(recounter, closer)) return 'not_needed';
  if (approver === null) return 'missing';
  if (approver.id === closer || !approver.permissions.includes(RECOUNT_APPROVER)) {
    return 'not_allowed';
  }
  return 'approved';
}

/**
 * Who closed the shift: the first count's person. When the tablet holds only a recount (its first
 * count never came back from the server), that recount's person, who also saw a result: asking
 * them for a PIN the server might not need errs on the safe side. Null: still open.
 */
export function closerOf(shift: Shift): string | null {
  return firstCount(shift)?.by ?? shift.close?.by ?? null;
}

/**
 * Whose PIN the tablet offers for this person's recount: everyone who may reopen but the closer.
 * Null: no PIN is needed (not the closer).
 */
export function recountApprovers(
  shift: Shift,
  staffId: string,
  reopeners: readonly PosStaff[],
): readonly PosStaff[] | null {
  const closer = closerOf(shift);
  if (closer === null || !recountNeedsManager(staffId, closer)) return null;
  return reopeners.filter((p) => p.id !== closer);
}
