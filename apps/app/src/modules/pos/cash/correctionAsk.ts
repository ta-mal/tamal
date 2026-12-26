import type { Permission, PosStaff } from '@tamal/api-client';
import type { Authority } from '../../../pin/authority';

export interface CorrectionAsk {
  /** Those who hold every permission the person lacks: one PIN allows it all. */
  approvers: readonly PosStaff[];
  /** #1530: the movement is a closed corte's receipt (`CashDesk.managerFixes`). */
  closedCorte: boolean;
}

/**
 * Whether Caja's "Corregir" asks a manager's PIN before it saves, and whose: a person without
 * `pos.cash_movement` (#1028), and #1530 one without `pos.reopen` correcting a closed corte's
 * receipt. Null: she may correct it herself. The store checks the same (`shiftStore.correct`).
 */
export function correctionAsk(
  movementId: string,
  managerFixes: ReadonlySet<string>,
  permissions: readonly Permission[],
  authority: Pick<Authority, 'cashApprovers' | 'reopeners'>,
): CorrectionAsk | null {
  const closedCorte = managerFixes.has(movementId);
  const lacking: (readonly PosStaff[])[] = [];
  if (!permissions.includes('pos.cash_movement')) lacking.push(authority.cashApprovers);
  if (closedCorte && !permissions.includes('pos.reopen')) lacking.push(authority.reopeners);
  const [first, ...rest] = lacking;
  if (first === undefined) return null;
  const approvers = first.filter((p) => rest.every((list) => list.some((q) => q.id === p.id)));
  return { approvers, closedCorte };
}
