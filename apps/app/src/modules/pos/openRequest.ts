import type { OrderTarget } from './useOrderActions';

/**
 * TM-2108: "Ver mesa" on the ready line asks Mesas to open a table (or to show the floor) from
 * any screen. A request waits until the POS floor is on screen and takes it; one made while it
 * already is takes effect at once. Also which table the waiter is inside, so the line does not
 * name the table she is looking at. Memory only.
 */
export type OpenRequest = OrderTarget | 'floor';

// TODO: #2112 clear a request nobody took when the waiter locks, so the next person never gets it.
let waiting: OpenRequest | null = null;
let inside: string | null = null;
const listeners = new Set<() => void>();
const insideListeners = new Set<() => void>();

export const openRequest = {
  ask: (request: OpenRequest): void => {
    waiting = request;
    for (const listener of [...listeners]) listener();
  },
  /** The request, once; null when none waits. */
  take: (): OpenRequest | null => {
    const request = waiting;
    waiting = null;
    return request;
  },
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** The screens tell which table's order is open (null: none). */
  noteInside: (tableId: string | null): void => {
    if (inside === tableId) return;
    inside = tableId;
    for (const listener of [...insideListeners]) listener();
  },
  inside: (): string | null => inside,
  subscribeInside: (listener: () => void): (() => void) => {
    insideListeners.add(listener);
    return () => {
      insideListeners.delete(listener);
    };
  },
};
