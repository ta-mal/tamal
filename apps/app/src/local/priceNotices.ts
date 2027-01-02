import type { PriceChange } from './repriceUnsent';

/**
 * TM-2129: the price changes a reprice made to an order's unsent lines, kept until the order's
 * screen shows them once (`take`). A reprice that runs while the order is not on screen (a pull
 * on Mesas) is told the next time the order opens. Memory only: a reload forgets the notice, the
 * lines keep their new price.
 */
const pending = new Map<string, PriceChange[]>();
const listeners = new Set<() => void>();
let version = 0;

export const priceNotices = {
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getVersion: (): number => version,
  /** Adds an order's changes; a dish changed again keeps its newest price, its lines add up. */
  say: (orderId: string, changes: readonly PriceChange[]): void => {
    if (changes.length === 0) return;
    const held = new Map((pending.get(orderId) ?? []).map((c) => [c.menuItemId, c]));
    for (const change of changes) {
      const before = held.get(change.menuItemId);
      held.set(change.menuItemId, { ...change, lines: (before?.lines ?? 0) + change.lines });
    }
    pending.set(orderId, [...held.values()]);
    version += 1;
    for (const listener of [...listeners]) listener();
  },
  /** The order's changes not shown yet, and forgets them. */
  take: (orderId: string): PriceChange[] => {
    const changes = pending.get(orderId) ?? [];
    pending.delete(orderId);
    return changes;
  },
};
