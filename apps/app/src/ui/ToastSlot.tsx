import { useLayoutEffect, useRef } from 'react';

/**
 * Where a toast appears. A toast must never sit on the navigation, on the title of a screen
 * or on the bar with its main action, so it has no fixed place on the page: it appears in a
 * slot, a line of no height that a surface puts where a message does no harm, and floats just
 * above that line.
 *
 * - The frame has one at the bottom of the screen's area: above the bar of a phone, beside
 *   the rail from a tablet up (`AppFrame`).
 * - A screen with a bar of its own at the bottom puts one above that bar; a screen with a
 *   pane to the side puts one in its main pane, so the message stays off the other.
 * - A sheet has one above its buttons: a message that answers something done in the sheet
 *   is in the sheet, where it can be read and tapped.
 *
 * The toast goes to the slot of the surface nearest the person: a sheet's before a screen's,
 * a screen's before the frame's, and of two alike the one that appeared last.
 */

interface Slot {
  element: HTMLElement;
  priority: number;
  order: number;
}

const slots: Slot[] = [];
const listeners = new Set<() => void>();
let counter = 0;
let current: HTMLElement | null = null;

function choose(): void {
  let best: Slot | undefined;
  for (const slot of slots) {
    if (
      best === undefined ||
      slot.priority > best.priority ||
      (slot.priority === best.priority && slot.order > best.order)
    ) {
      best = slot;
    }
  }
  const next = best?.element ?? null;
  if (next === current) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

function register(element: HTMLElement, priority: number): () => void {
  const slot: Slot = { element, priority, order: counter++ };
  slots.push(slot);
  choose();
  return () => {
    slots.splice(slots.indexOf(slot), 1);
    choose();
  };
}

/** For the `Toaster`: the slot a toast goes to now, or null when the page has none. */
export const toastSlots = {
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getCurrent: (): HTMLElement | null => current,
};

/** The three kinds of surface, from the farthest to the nearest. */
const PRIORITY = { frame: 0, screen: 1, sheet: 2 } as const;

/**
 * A place for toasts: put it where the bottom edge of a message may be. It takes no room.
 * `of` says whose it is; a screen's is the default.
 */
export function ToastSlot({ of = 'screen' }: { of?: keyof typeof PRIORITY }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    return register(element, PRIORITY[of]);
  }, [of]);
  return <div className="toast-slot" ref={ref} />;
}
