/**
 * A counter that moves every time this device writes an order. Screens that read the local
 * database read again when it moves, as they do when a sync changed the data (`useSyncState`).
 */
let count = 0;
const listeners = new Set<() => void>();

export const localWrites = {
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getCount: (): number => count,
};

export function notifyWrite(): void {
  count += 1;
  for (const listener of [...listeners]) listener();
}
