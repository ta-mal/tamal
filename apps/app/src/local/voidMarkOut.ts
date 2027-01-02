import { hasPermission, type Order, type PosStaff } from '@tamal/api-client';
import type { LocalDb } from '../db/types';
import type { PinKeys } from '../pin/pinCrypto';
import { markAvailability } from './availability';
import { stampedToServer } from './serverClock';
import { shownAvailable } from './soldOutDay';

/** The person may mark a dish sold out, on this tablet's staff list (the server's rule, 5.11). */
async function holdsSoldOut(db: LocalDb, staffId: string): Promise<boolean> {
  const [row] = await db.query(`SELECT doc FROM staff WHERE id = ?`, [staffId]);
  if (row === undefined) return false;
  const person = JSON.parse(String(row.doc)) as PosStaff;
  return person.is_active && hasPermission(person.permissions, 'pos.sold_out');
}

/**
 * TM-2330 (proposed, recommended default, waiter loop r170): the second proof of a void with
 * "Se acabó" and "Y marcar agotado" on. A proof key is for one proof, so the void's proof would
 * zero it: this copy is taken before, for the same manager at the same moment, and is zeroed by
 * `markOutWithVoid` whatever happens (the caller zeroes it too when the void is refused).
 */
export function keyForMark(keys: PinKeys): PinKeys {
  return { proofKey: Uint8Array.from(keys.proofKey) };
}

/**
 * Marks the voided line's dish agotado ("Por hoy") with the manager's own proof, subject
 * `item_sold_out` over the dish at the void's instant (on the server's clock, as a menu card's
 * mark), so the server checks it as any manager's mark (contract 5.11). Call it only once the void
 * stands. True when the dish reads agotado on this tablet now: a dish this tablet already shows
 * agotado keeps the mark it has (a "Hasta que lo quite" is never cut to "Por hoy") and no proof is
 * made; a "Por hoy" whose end has passed counts as for sale. False when the dish is not on this
 * tablet's menu, is the off-menu item, the manager does not hold `pos.sold_out` on this tablet's
 * staff list (the server would refuse the mark), or the mark could not be saved; the void stands
 * either way. The key is zeroed in every case.
 */
export async function markOutWithVoid(
  db: LocalDb,
  order: Order,
  lineId: string,
  deviceId: string,
  authorizer: { staffId: string; keys: PinKeys },
  voidAtMs: number,
): Promise<boolean> {
  try {
    const line = order.lines?.find((l) => l.id === lineId);
    if (line === undefined) return false;
    const [row] = await db.query(
      `SELECT json_extract(doc, '$.is_available') AS available,
              json_extract(doc, '$.off_menu') AS off_menu,
              json_extract(doc, '$.sold_out.ends_at') AS ends_at
         FROM menu_item WHERE id = ?`,
      [line.menu_item_id],
    );
    if (row === undefined || row.off_menu === 1) return false;
    const serverNow = stampedToServer(voidAtMs);
    const endsAt = row.ends_at == null ? null : String(row.ends_at);
    // TODO: #2334 a "Hasta que lo quite" another tablet marked and this one has not pulled yet is
    // still cut to "Por hoy" by the later clock; the server should keep the longer mark.
    if (!shownAvailable(row.available !== 0, endsAt, serverNow)) return true;
    if (!(await holdsSoldOut(db, authorizer.staffId))) return false;
    await markAvailability(db, {
      itemId: line.menu_item_id,
      isAvailable: false,
      deviceId,
      authorizer,
      nowMs: serverNow,
    });
    return true;
  } catch {
    return false;
  } finally {
    authorizer.keys.proofKey.fill(0);
  }
}
