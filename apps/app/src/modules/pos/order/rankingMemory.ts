/**
 * #1323: "Lo más pedido" is sorted when a waiter enters an order, and the dishes stay where they
 * were for as long as she works on that order: leaving to Mesas after a send and coming back for
 * the next round shows the same tiles, so a dish is where she learned it is. A different order, or
 * the same one after a while, sorts again from what the tablet sold since.
 */
const KEEP_MS = 2 * 60 * 60 * 1000;
const MAX_ORDERS = 50;

const remembered = new Map<string, { ranked: readonly string[]; at: number }>();

/** The ranking this order was entered with, or null when it is new or the memory ran out. */
export function rankingOf(orderId: string | null, now: number): readonly string[] | null {
  if (orderId === null) return null;
  const found = remembered.get(orderId);
  if (found === undefined) return null;
  if (now - found.at > KEEP_MS) {
    remembered.delete(orderId);
    return null;
  }
  return found.ranked;
}

/** Keeps the ranking an order was entered with (the first one stands until it runs out). */
export function rememberRanking(orderId: string, ranked: readonly string[], now: number): void {
  // An empty ranking (no sales yet) is not a layout anybody learned: the next entry sorts afresh.
  if (ranked.length === 0 || rankingOf(orderId, now) !== null) return;
  remembered.set(orderId, { ranked, at: now });
  if (remembered.size > MAX_ORDERS) {
    const oldest = remembered.keys().next().value;
    if (oldest !== undefined) remembered.delete(oldest);
  }
}

/** For tests. */
export function forgetRankings(): void {
  remembered.clear();
}
