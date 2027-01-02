import type { PosStaff, Shift } from '@tamal/api-client';
import type { Authority } from '../../../pin/authority';
import { recountAlone, recountApprovers } from '../../../local/recountPin';

/**
 * #175 (proposed, "recontar-pin"; design 08 section 6.2): the PIN the recount sheet asks for. The
 * closer saw "Debía haber" and the difference, so someone else who may reopen types theirs; the
 * last digit saves the new count. Null: no PIN is needed (a manager counting another person's
 * shift). TM-2264 (proposed, "recuento-marcado"): with nobody else here who may, a closer who may
 * reopen types her own (`alone`); with nobody at all (`approvers` empty) the sheet says so first.
 */
export interface RecountAsk {
  authority: Authority;
  /** Who may allow it: everyone with a PIN who may reopen, but the closer; or the closer alone. */
  approvers: readonly PosStaff[];
  /** TM-2264: the closer is the only one here with a PIN who may reopen: her own PIN saves it. */
  alone: boolean;
}

export function recountAskOf(
  shift: Shift,
  staffId: string,
  authority: Authority,
): RecountAsk | null {
  const approvers = recountApprovers(shift, staffId, authority.reopeners);
  if (approvers === null) return null;
  return { authority, approvers, alone: recountAlone(shift, staffId, authority.reopeners) };
}
