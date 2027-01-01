import { useCallback, useSyncExternalStore } from 'react';

/** A media query as state; `window.matchMedia` is the one source. */
export function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      const q = window.matchMedia(query);
      q.addEventListener('change', cb);
      return () => {
        q.removeEventListener('change', cb);
      };
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}
