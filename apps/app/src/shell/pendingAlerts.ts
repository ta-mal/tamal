import { useSyncExternalStore } from 'react';

/** How many alerts nobody has marked as seen, over every branch of the account: the number on
 * "Alertas" in the navigation. Its own screen says it too, as each one is seen. */
let pending = 0;
const heard = new Set<() => void>();

export function setPendingAlerts(n: number): void {
  if (n === pending) return;
  pending = n;
  heard.forEach((f) => {
    f();
  });
}

export const usePendingAlerts = (): number =>
  useSyncExternalStore(
    (f) => {
      heard.add(f);
      return () => heard.delete(f);
    },
    () => pending,
  );
