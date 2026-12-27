import type { KitchenLineView, KitchenTicketView } from '../../../local/kitchenDocs';

/**
 * #1712: what Cocina remembers of its own taps while they save: a ticket's "Listo" held for its
 * 5 seconds of "Deshacer" (and hidden once saved until the list catches up), and a dish tapped
 * done or back (shown in its new state until the list reads it). Pure, so the rules are tested
 * without a screen (`cocinaTaps.test.ts`).
 */

/** A ticket's "Listo" tapped on this screen: hidden while held, `saved` once it saved. */
export interface Held {
  ticket: KitchenTicketView;
  title: string;
  saved: boolean;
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

/** The list shows the ticket with a dish to make that a "Listo" held here did not name. */
export function stillToMake(listed: KitchenTicketView, held: KitchenTicketView): boolean {
  return listed.lineIds.some((id) => !held.lineIds.includes(id));
}

/**
 * The "Listo" holds to keep when the list changes: one still in its "Deshacer" time stays; a
 * saved one stays hidden while the list still has its ticket (it has not read the save yet),
 * unless the list shows a dish to make that "Listo" did not name (another screen sent it back).
 */
export function keptHeld(all: readonly Held[], tickets: readonly KitchenTicketView[]): Held[] {
  const live = new Map(tickets.map((t) => [t.key, t] as const));
  return all.filter((h) => {
    if (!h.saved) return true;
    const listed = live.get(h.ticket.key);
    return listed !== undefined && !stillToMake(listed, h.ticket);
  });
}

/**
 * The holds once a held "Listo" saved: its ticket stays hidden (no flicker back while the list
 * reads it), unless the list already shows it with a dish that "Listo" did not name.
 */
export function savedHeld(
  all: readonly Held[],
  ticket: KitchenTicketView,
  tickets: readonly KitchenTicketView[],
): Held[] {
  const listed = tickets.find((t) => t.key === ticket.key);
  return listed !== undefined && stillToMake(listed, ticket)
    ? all.filter((h) => h.ticket.key !== ticket.key)
    : all.map((h) => (h.ticket.key === ticket.key ? { ...h, saved: true } : h));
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
