import { isApiError, type Role, type Staff } from '@tamal/api-client';

/**
 * The rules of the staff screen, with no screen in them (contract 3, "Staff and devices"). The
 * API checks everything again: these only decide what the screen offers.
 */

/** The roles a restaurant's people may have, in the order the screen offers them. */
const POS_ROLES: readonly Role[] = ['cashier', 'waiter', 'kitchen'];
const ALL_ROLES: readonly Role[] = ['owner', 'admin', 'manager', ...POS_ROLES];

/**
 * The roles someone may give or change, by their own role. The same rule as the API's
 * (`app.staff_role_allowed`, supabase/migrations/20261212235000_staff_writes.sql): an owner any
 * but support; an admin the same but never owner; a manager only cashier, waiter and kitchen.
 * A role without `staff.manage` never reaches this screen; it gets nothing here either.
 */
export function rolesYouMayGive(mine: Role): readonly Role[] {
  if (mine === 'owner') return ALL_ROLES;
  if (mine === 'admin') return ALL_ROLES.filter((r) => r !== 'owner');
  if (mine === 'manager') return POS_ROLES;
  return [];
}

const collator = new Intl.Collator('es-MX', { numeric: true, sensitivity: 'base' });

/**
 * The active (or deactivated) people who work at one location, by name ("Mesero 2" before
 * "Mesero 10"). Whether the manager may change one is the server's `Staff.editable`.
 */
export function peopleAt(
  staff: readonly Staff[],
  place: string,
  which: 'active' | 'inactive' = 'active',
): Staff[] {
  return staff
    .filter((p) => p.is_active === (which === 'active') && p.location_ids.includes(place))
    .sort((a, b) => collator.compare(a.display_name, b.display_name));
}

/**
 * Saving these locations for this person would remove their PIN: the API clears it when a
 * location is added to someone who has one (removing a location keeps it).
 */
export function clearsPin(person: Staff, picked: readonly string[]): boolean {
  return person.has_pin && picked.some((id) => !person.location_ids.includes(id));
}

/** The contract's PIN: 4 to 6 digits (ASCII only). */
const PIN = /^[0-9]{4,6}$/;

/** A PIN typed twice: right, not 4 to 6 digits, or not the same both times. */
export function checkPin(pin: string, again: string): 'ok' | 'format' | 'mismatch' {
  if (!PIN.test(pin)) return 'format';
  return pin === again ? 'ok' : 'mismatch';
}

/** The API refused a PIN because an active colleague of the location already uses it. */
export function isPinTaken(error: unknown): boolean {
  return isApiError(error) && error.status === 409 && error.details.some((d) => d.field === 'pin');
}
