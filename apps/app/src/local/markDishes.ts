import type { PinSession, SoldOutUntil } from '@tamal/api-client';
import { markAvailability } from './availability';
import type { MenuEntry } from './queries';
import { onServerClock } from './serverClock';
import { localDb } from './store';

/** How long a dish's mark lasts, as the list shows it: no end is "Hasta que lo quite". */
export const untilOf = (item: Pick<MenuEntry, 'soldOut'>): SoldOutUntil =>
  item.soldOut?.ends_at === null ? 'removed' : 'day_end';

/**
 * #1877: one sold-out (or back on sale) fact per dish, each added by its own id (the same write as
 * one mark), in the order given, with the PIN session of the person at the screen. The first that
 * fails stops the rest: `marked` is what was written, `failed` says the rest was not. Cocina's
 * "Agotar" and Alertas' "Agotar platillos con ..." (TM-2289) both mark through here.
 */
export async function markDishes(
  pos: { deviceId: string },
  session: PinSession,
  items: readonly MenuEntry[],
  available: boolean,
  until: SoldOutUntil,
): Promise<{ marked: MenuEntry[]; failed: boolean }> {
  const marked: MenuEntry[] = [];
  try {
    const db = await localDb();
    for (const item of items) {
      await markAvailability(db, {
        itemId: item.id,
        isAvailable: available,
        deviceId: pos.deviceId,
        session,
        until,
        // The server's clock, as the menu card's marks (never before the PIN: markAvailability).
        nowMs: onServerClock(Date.now()),
      });
      marked.push(item);
    }
  } catch {
    return { marked, failed: true };
  }
  return { marked, failed: false };
}
