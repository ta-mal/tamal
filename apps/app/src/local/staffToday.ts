import { S } from '../strings';

/**
 * #1736 (proposed, recommended default "caja-con-fondo"; waiter loop r33): who works today. A
 * manager's Caja says "Hoy trabajan: Ana, Beto, Chuy", from the server
 * (`GET /v1/locations/{id}/staff-today`): who typed their PIN on a tablet of the location during
 * its business day. The server tells only someone who may reopen (`pos.reopen`), and the tablet
 * asks only for such a person: the server's `tamal_pos_core.staff_today.may_see_staff_today` is
 * the same rule, and both are tested against `packages/api-contracts/vectors/staff_today.json`.
 */
export const SEES_STAFF_TODAY = 'pos.reopen';

/** May a holder of `permissions` be told who works today? */
export function maySeeStaffToday(permissions: readonly string[]): boolean {
  return permissions.includes(SEES_STAFF_TODAY);
}

/** The row's words for these names, in the server's order; null when nobody is listed. */
export function staffTodayText(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  return S.pos.cash.staffToday(names.join(', '), names.length);
}
