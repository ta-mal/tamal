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

/**
 * TM-2264 (proposed, "recuento-marcado"): `self_approved` is the closer who may reopen allowing
 * her own; it stands only when nobody else with a PIN here may (the server checks that from its
 * own staff records and refuses the recount otherwise: `needs_second_manager`).
 */
export type RecountApproval =
  'not_needed' | 'approved' | 'missing' | 'not_allowed' | 'self_approved';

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
  if (!approver.permissions.includes(RECOUNT_APPROVER)) return 'not_allowed';
  return approver.id === closer ? 'self_approved' : 'approved';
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
 * Whose PIN the tablet offers for this person's recount: everyone who may reopen but the closer;
 * TM-2264: when nobody else may and the closer may herself, the closer alone (`recountAlone`).
 * `reopeners` are the active people with a PIN who may reopen. Null: no PIN is needed (not the
 * closer).
 */
export function recountApprovers(
  shift: Shift,
  staffId: string,
  reopeners: readonly PosStaff[],
): readonly PosStaff[] | null {
  const closer = closerOf(shift);
  if (closer === null || !recountNeedsManager(staffId, closer)) return null;
  const others = reopeners.filter((p) => p.id !== closer);
  return others.length > 0 ? others : reopeners.filter((p) => p.id === closer);
}

/**
 * TM-2264 (proposed, "recuento-marcado"): this person closed the shift, may reopen and has a PIN,
 * and nobody else here with a PIN may: she saves her recount with her own PIN, and the corte says
 * "Recontado sin segundo gerente". The server decides it again from its own records.
 */
export function recountAlone(
  shift: Shift,
  staffId: string,
  reopeners: readonly PosStaff[],
): boolean {
  const closer = closerOf(shift);
  if (closer === null || !recountNeedsManager(staffId, closer)) return false;
  return reopeners.length > 0 && reopeners.every((p) => p.id === closer);
}
