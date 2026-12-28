import { useEffect, useRef } from 'react';

/**
 * Waiter loop r45 nit (#1806): a tap on the navigation's place that is already on screen (the
 * rail's "Mesas" while an order is open) asks the screen on top of it to go back to the place's
 * start, the way that screen's own back button does ("Volver a las mesas": its question about
 * dishes nobody sent included, so nothing is lost). Only the screen that asked last answers (a
 * stack: an order screen over the floor). Any other place is just chosen, as before.
 */
type Handler = () => void;

const stack: Handler[] = [];

export const reselectHandlers = {
  /** Answer a tap on the current place; returns how to stop answering. */
  add(handler: Handler): () => void {
    stack.push(handler);
    return () => {
      const at = stack.lastIndexOf(handler);
      if (at >= 0) stack.splice(at, 1);
    };
  },
};

/** The navigation's tap: `key` the place tapped, `current` the one on screen. */
export function goTo(key: string, current: string | null, go: (key: string) => void): void {
  if (key === current) stack.at(-1)?.();
  go(key);
}

/** A screen that answers a tap on its place in the navigation by going back (`onReselect`). */
export function useOnReselect(onReselect: (() => void) | null): void {
  const latest = useRef(onReselect);
  latest.current = onReselect;
  const active = onReselect !== null;
  useEffect(() => {
    if (!active) return undefined;
    return reselectHandlers.add(() => {
      latest.current?.();
    });
  }, [active]);
}
