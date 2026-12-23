import { useEffect, useSyncExternalStore } from 'react';

/** What the screen says it shows: a branch, null for every branch, undefined when it says nothing. */
type Shown = string | null | undefined;
let shown: Shown;
const heard = new Set<() => void>();
const set = (name: Shown) => {
  if (name === shown) return;
  shown = name;
  heard.forEach((f) => {
    f();
  });
};

/** A screen with a branch filter tells the bar which one it shows; leaving it says nothing
 * again, and the bar goes back to the branch the person works on. */
export function useShowBranch(name: Shown): void {
  useEffect(() => {
    set(name);
  }, [name]);
  useEffect(
    () => () => {
      set(undefined);
    },
    [],
  );
}

export const useBranch = (): Shown =>
  useSyncExternalStore(
    (f) => {
      heard.add(f);
      return () => heard.delete(f);
    },
    () => shown,
  );
