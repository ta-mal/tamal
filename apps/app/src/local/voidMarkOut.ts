import type { Order } from '@tamal/api-client';
import type { LocalDb } from '../db/types';
import type { PinKeys } from '../pin/pinCrypto';
import { markAvailability } from './availability';
import { stampedToServer } from './serverClock';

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
 * stands. True when the dish reads agotado on this tablet now: a dish already agotado keeps the
 * mark it has (a "Hasta que lo quite" is never cut to "Por hoy") and no proof is made. False when
 * the dish is not on this tablet's menu, is the off-menu item, or the mark could not be saved; the
 * void stands either way. The key is zeroed in every case.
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
              json_extract(doc, '$.off_menu') AS off_menu
         FROM menu_item WHERE id = ?`,
      [line.menu_item_id],
    );
    if (row === undefined || row.off_menu === 1) return false;
    if (row.available === 0) return true;
    await markAvailability(db, {
      itemId: line.menu_item_id,
      isAvailable: false,
      deviceId,
      authorizer,
      nowMs: stampedToServer(voidAtMs),
    });
    return true;
  } catch {
    return false;
  } finally {
    authorizer.keys.proofKey.fill(0);
  }
}
