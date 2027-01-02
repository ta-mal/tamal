/**
 * TM-2253: the area chip a waiter chose on Mesas is kept while the same person stays signed in
 * on this tablet (across opening a table and coming back, when the floor is mounted again). A
 * new sign-in, or another person, starts on every area. One value: the tablet has one person
 * at the screen at a time. Display only; nothing here is saved or synced.
 */
interface Kept {
  staffId: string;
  /** The PIN session the person typed their PIN in (`null` where a test has none). */
  session: string | null;
  areaId: string;
}

let kept: Kept | null = null;

/** The area this person chose in this sign-in, or `null` (every area). */
export function keptArea(staffId: string | null, session: string | null): string | null {
  if (staffId === null || kept === null) return null;
  return kept.staffId === staffId && kept.session === session ? kept.areaId : null;
}

/** Remembers the chosen area (`null`, "Todas las áreas", forgets it). */
export function keepArea(staffId: string | null, session: string | null, areaId: string | null) {
  if (staffId === null || areaId === null) {
    // Only this person's choice is cleared; it is the only one held.
    if (kept === null || staffId === null || kept.staffId === staffId) kept = null;
    return;
  }
  kept = { staffId, session, areaId };
}

/** For tests: forget everything. */
export function forgetKeptArea() {
  kept = null;
}
