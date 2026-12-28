import type { PosStaff } from '@tamal/api-client';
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

/**
 * #1884 (proposed, recommended default, waiter loop r63): a person added with no PIN is on the
 * tablet's list (`pin` null) but cannot sign in, so "¿Quién eres?" hides them. These are the
 * names of the location's active people with no PIN, from the list the tablet already holds
 * (the server sends this location's people only, and never a PIN here).
 */
export function staffWithoutPin(
  staff: readonly Pick<PosStaff, 'display_name' | 'is_active' | 'pin'>[] | null | undefined,
): string[] {
  return (staff ?? [])
    .filter((p) => p.is_active && p.pin === null)
    .map((p) => p.display_name)
    .sort((a, b) => a.localeCompare(b, 'es'));
}

/** How many people "¿Quién eres?" hides for lack of a PIN. */
export function hiddenForNoPin(
  staff: readonly Pick<PosStaff, 'display_name' | 'is_active' | 'pin'>[] | null | undefined,
): number {
  return staffWithoutPin(staff).length;
}

/** A manager's Caja line for those people; null when there are none. */
export function noPinText(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  return S.pos.cash.noPin(names.join(', '), names.length);
}

/** What a manager does about them. */
export function noPinHint(count: number): string {
  return S.pos.cash.noPinHint(count);
}

/** The row's words for these names, in the server's order; null when nobody is listed. */
export function staffTodayText(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  return S.pos.cash.staffToday(names.join(', '), names.length);
}
