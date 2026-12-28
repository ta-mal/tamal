import type { Order } from '@tamal/api-client';
import type { KitchenLineView, KitchenTicketView } from '../../../local/kitchenDocs';

/**
 * #1712: what Cocina remembers of its own taps: a ticket's "Listo" with its 5 seconds of
 * "Deshacer", and a dish tapped done or back (shown in its new state until the list reads it).
 * Pure, so the rules are tested without a screen (`cocinaTaps.test.ts`).
 *
 * #1762: a "Listo" is written on the tablet at the tap, before the ticket hides, so a tablet
 * that closes within the "Deshacer" seconds keeps it; "Deshacer" adds the `kitchen_recalled`
 * that takes it back, as "Volver a cocina" does.
 */

/**
 * A ticket's "Listo" tapped on this screen, already written. Its ticket stays hidden until the
 * orders are read again after the write (`read`); from then on the list is the truth, so a ticket
 * another screen sent back, or whose "Listo" the server could not prove, shows again. "Deshacer"
 * shows until `over` (its 5 seconds ended). `eventId`: the `kitchen_ready` it wrote, which
 * "Deshacer" names (null if the written order did not show it: "Deshacer" cannot take it back).
 */
export interface Held {
  ticket: KitchenTicketView;
  title: string;
  over: boolean;
  read: boolean;
  eventId: string | null;
}

/** The tickets kept hidden: those whose "Listo" the list has not read yet. */
export function hiddenKeys(all: readonly Held[]): Set<string> {
  return new Set(all.filter((h) => !h.read).map((h) => h.ticket.key));
}

/**
 * The orders were read again: the list has every "Listo" written before, so none hides its
 * ticket any longer, and those whose "Deshacer" is over go. The same list when nothing changes.
 */
export function readHeld(all: readonly Held[]): readonly Held[] {
  if (all.every((h) => h.read && !h.over)) return all;
  return all.filter((h) => !h.over).map((h) => (h.read ? h : { ...h, read: true }));
}

/** A "Listo"'s "Deshacer" ended: it goes if the list read it, else at the next read. */
export function overHeld(all: readonly Held[], key: string): Held[] {
  return all.flatMap((h) => {
    if (h.ticket.key !== key) return [h];
    return h.read ? [] : [{ ...h, over: true }];
  });
}

/**
 * #1762: the "Listo" a tap just wrote: the order store adds it as the order's last event, so the
 * last event of the order it hands back, when it is a `kitchen_ready` of this station.
 */
export function writtenReadyId(order: Pick<Order, 'events'>, stationId: string): string | null {
  const last = (order.events ?? []).at(-1);
  if (last?.kind !== 'kitchen_ready' || last.data?.station_id !== stationId) return null;
  return last.id;
}

/** A dish tapped on this screen: the state it was tapped to, and whether its save is done. */
export interface Toggle {
  done: boolean;
  saved: boolean;
}

/** One dish of one ticket on this screen. */
export function dishKey(ticket: KitchenTicketView, line: KitchenLineView): string {
  return `${ticket.key}:${line.id}`;
}

/** The dish taps to keep when the list changes: one the list does not show yet. */
export function keptToggles(
  all: ReadonlyMap<string, Toggle>,
  tickets: readonly KitchenTicketView[],
): Map<string, Toggle> {
  const shown = new Map<string, boolean>();
  for (const ticket of tickets) {
    for (const line of ticket.lines) shown.set(dishKey(ticket, line), line.done);
  }
  return new Map([...all].filter(([key, tap]) => shown.get(key) === !tap.done));
}

/**
 * The dish taps to keep when the orders were read again: those still saving. One whose save is
 * done shows the list's own state now, even when another screen's fact keeps the list from
 * showing what was tapped.
 */
export function readToggles(all: ReadonlyMap<string, Toggle>): Map<string, Toggle> {
  return new Map([...all].filter(([, tap]) => !tap.saved));
}

/**
 * A dish tap whose save is done; `reread`: the orders were read again since the tap, so the list
 * already shows the truth and the tap goes; else it waits for the next read (`readToggles`).
 */
export function savedToggle(
  all: ReadonlyMap<string, Toggle>,
  key: string,
  reread: boolean,
): ReadonlyMap<string, Toggle> {
  const tap = all.get(key);
  if (tap === undefined) return all;
  const next = new Map(all);
  if (reread) next.delete(key);
  else next.set(key, { ...tap, saved: true });
  return next;
}
