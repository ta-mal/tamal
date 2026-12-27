import type { PosStaff, Shift } from '@tamal/api-client';
import type { Authority } from '../../../pin/authority';
import { recountApprovers } from '../../../local/recountPin';

/**
 * #175 (proposed, "recontar-pin"; design 08 section 6.2): the PIN the recount sheet asks for. The
 * closer saw "Debía haber" and the difference, so someone else who may reopen types theirs; the
 * last digit saves the new count. Null: no PIN is needed (a manager counting another person's
 * shift).
 */
export interface RecountAsk {
  authority: Authority;
  /** Who may allow it: everyone with a PIN who may reopen, but the closer. */
  approvers: readonly PosStaff[];
}

export function recountAskOf(
  shift: Shift,
  staffId: string,
  authority: Authority,
): RecountAsk | null {
  const approvers = recountApprovers(shift, staffId, authority.reopeners);
  return approvers === null ? null : { authority, approvers };
}
