import { useLayoutEffect, useRef, useState } from 'react';

/**
 * A list that scrolls inside a small box (the payments and the checks strips, #986) is reached
 * by keyboard through the buttons in its rows. When it scrolls and has none that can take focus
 * (every check paid, every payment reversed, a person who may not reverse), a keyboard has no
 * way to see the rows below: then the list itself becomes a tab stop, so the arrow keys scroll it.
 *
 * Gives the ref for the list and the `tabIndex` to put on it (`undefined`: not a tab stop).
 */
export function useScrollStop<T extends HTMLElement>(): {
  ref: React.RefObject<T | null>;
  tabIndex: 0 | undefined;
} {
  const ref = useRef<T | null>(null);
  const [stop, setStop] = useState(false);
  // After every render (a row changed state, a button went busy) and when the box is resized.
  useLayoutEffect(() => {
    const list = ref.current;
    if (list === null) return;
    const measure = () => {
      const scrolls = list.scrollHeight > list.clientHeight;
      setStop(scrolls && list.querySelector('button:not(:disabled)') === null);
    };
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(list);
    return () => {
      watcher.disconnect();
    };
  });
  return { ref, tabIndex: stop ? 0 : undefined };
}
