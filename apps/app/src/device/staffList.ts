import type { PosStaff } from '@tamal/api-client';

/**
 * #1764 ("personal-al-momento"): what a pull says about the staff, applied to the tablet's list
 * fact by fact. A person is replaced whole by id where they were, a new one goes after the
 * others, a deleted id goes (a deletion wins over an upsert of the same id). The same facts
 * always give the same list.
 */
export function mergeStaff(
  list: readonly PosStaff[],
  upserts: readonly PosStaff[],
  deletedIds: readonly string[],
): PosStaff[] {
  const gone = new Set(deletedIds);
  const fresh = new Map<string, PosStaff>();
  for (const person of upserts) if (!gone.has(person.id)) fresh.set(person.id, person);
  const kept = list.filter((p) => !gone.has(p.id)).map((p) => fresh.get(p.id) ?? p);
  const known = new Set(list.map((p) => p.id));
  return [...kept, ...[...fresh.values()].filter((p) => !known.has(p.id))];
}

/**
 * #1768: the person signed in lost their access by the list the tablet keeps: they left it
 * (given up in Personal, or moved off the location) or it marks them inactive. The server already
 * refuses them; the tablet then signs them out. No list known (null) says nothing.
 */
export function accessLost(list: readonly PosStaff[] | null, staffId: string): boolean {
  if (list === null) return false;
  return !list.some((p) => p.id === staffId && p.is_active);
}
