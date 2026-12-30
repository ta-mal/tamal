import { useCallback, useEffect, useState } from 'react';
import { backIsPressing } from './shell/backGesture';

/**
 * One query parameter of the address bar as state: `parse` turns the raw text into a value or
 * null (anything invalid, or absent, becomes `fallback` silently). A change rewrites the URL in
 * place (replaceState, not pushState): going back leaves the screen rather than stepping through
 * every period tap, and the entry's own URL, so back/forward between screens, keeps the choice.
 * The default is left out of the URL to keep it short.
 */
export function useUrlParam<T extends string>(
  name: string,
  parse: (raw: string) => T | null,
  fallback: T,
): [T, (next: T) => void] {
  const read = useCallback(() => {
    const raw = new URLSearchParams(window.location.search).get(name);
    return (raw === null ? null : parse(raw)) ?? fallback;
  }, [name, parse, fallback]);
  const [value, setValue] = useState(read);
  useEffect(() => {
    const onPop = () => {
      // TM-2140: the system Back answered by the app is not a step through this screen's history.
      if (backIsPressing()) return;
      setValue(read());
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
    };
  }, [read]);
  const set = useCallback(
    (next: T) => {
      const url = new URL(window.location.href);
      if (next === fallback) url.searchParams.delete(name);
      else url.searchParams.set(name, next);
      window.history.replaceState(window.history.state, '', url);
      setValue(next);
    },
    [name, fallback],
  );
  return [value, set];
}
