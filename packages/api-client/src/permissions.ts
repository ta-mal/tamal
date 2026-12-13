import { OPERATION_ACCESS, ROLE_PERMISSIONS } from './generated/contract';
import type { OperationName } from './generated/operations';
import type { Permission, Role } from './generated/schemas';

/**
 * What a person may see and do. The tables come from the contract (`x-permission` on each
 * operation, `x-role-permissions` for the roles), so the app never copies them by hand.
 *
 * `held` is the list the API gave: `Me.permissions` for a login, `PosStaff.permissions` for a
 * person on a POS device. The API checks again; this only decides what the app shows.
 */

/** Whether a list of permissions includes one. `null` means nothing is needed. */
export function hasPermission(held: readonly Permission[], needed: Permission | null): boolean {
  return needed === null || held.includes(needed);
}

/** The permission an operation needs, or null when any login (or any paired device) may call it. */
export function permissionOf(operation: OperationName): Permission | null {
  return OPERATION_ACCESS[operation].permission;
}

/** Whether someone holding `held` may call an operation: hide the button when this is false. */
export function canCall(held: readonly Permission[], operation: OperationName): boolean {
  return hasPermission(held, permissionOf(operation));
}

/** What a role may do. A role's permissions are fixed in the MVP. */
export function permissionsOfRole(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}

export function roleHasPermission(role: Role, permission: Permission): boolean {
  return permissionsOfRole(role).includes(permission);
}
