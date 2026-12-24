import { useSyncExternalStore } from 'react';

/** How many alerts nobody has marked as seen, over every branch of the account: the number on
 * "Alertas" in the navigation. Its own screen says it too, as each one is seen. */
let pending = 0;
const heard = new Set<() => void>();

/** The navigation's own count while it is on its way. The server works the alerts out for one read at a
 * time, so a list asked meanwhile would not have what the person just changed: it waits for this. */
let counting: Promise<void> = Promise.resolve();
export const setCounting = (asked: Promise<void>): void => {
  counting = asked;
};
export const counted = (): Promise<void> => counting;

export function setPendingAlerts(n: number): void {
  if (n === pending) return;
  pending = n;
  heard.forEach((f) => {
    f();
  });
}

/** One that was marked as seen is pending again, and its screen is no longer there to count it. */
export const onePendingMore = (): void => {
  setPendingAlerts(pending + 1);
};

export const usePendingAlerts = (): number =>
  useSyncExternalStore(
    (f) => {
      heard.add(f);
      return () => heard.delete(f);
    },
    () => pending,
  );
