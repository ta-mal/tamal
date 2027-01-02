import { type RefObject, useLayoutEffect, useState } from 'react';

/**
 * TM-2254 (waiter loop r148, proposed, recommended default): a ticket is "tall" when it is taller
 * than the room the cook scrolls in (the panel below the pinned bar). Only then does "Listo"
 * stick to the screen's bottom (#1924, so it stays reachable on a very long ticket); on every
 * other ticket it stays under the last dish and never covers one. Nothing measured yet is not tall.
 */
export function isTallTicket(ticketHeight: number, roomHeight: number): boolean {
  return roomHeight > 0 && ticketHeight > roomHeight;
}

/** The room a ticket scrolls in: the panel's height less the bar pinned above the grid. */
function roomOf(ticket: HTMLElement): { scroller: Element | null; room: number } {
  const scroller = ticket.closest('.panel');
  if (scroller === null) return { scroller: null, room: 0 };
  const bar = scroller.querySelector('.cocina-bar');
  const barHeight = bar instanceof HTMLElement ? bar.offsetHeight : 0;
  return { scroller, room: scroller.clientHeight - barHeight };
}

/** Whether this ticket is taller than the screen's room, re-measured when either resizes. */
export function useTallTicket(ref: RefObject<HTMLElement | null>): boolean {
  const [tall, setTall] = useState(false);
  useLayoutEffect(() => {
    const ticket = ref.current;
    if (ticket === null) return undefined;
    const measure = () => {
      setTall(isTallTicket(ticket.offsetHeight, roomOf(ticket).room));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watcher = new ResizeObserver(measure);
    watcher.observe(ticket);
    const { scroller } = roomOf(ticket);
    if (scroller !== null) {
      watcher.observe(scroller);
      // The bar's height is part of the room: watch it too.
      const bar = scroller.querySelector('.cocina-bar');
      if (bar !== null) watcher.observe(bar);
    }
    return () => {
      watcher.disconnect();
    };
  }, [ref]);
  return tall;
}
