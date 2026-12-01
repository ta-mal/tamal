import type { KitchenTicket, KitchenTicketLine } from '@tamal/escpos';
import type { DraftLine } from '../db/store';

/**
 * Turns the test order into a kitchen ticket: equal dishes are grouped ("3 x Taco al pastor")
 * in the order they were first tapped.
 */
export function ticketFromDraft(
  draft: readonly DraftLine[],
  header: { station: string; destination: string; waiter: string | null; now: Date },
): KitchenTicket {
  const counts = new Map<string, { name: string; qty: number }>();
  for (const line of draft) {
    const entry = counts.get(line.menu_item_id);
    if (entry) entry.qty += 1;
    else counts.set(line.menu_item_id, { name: line.name, qty: 1 });
  }
  const lines: KitchenTicketLine[] = [...counts.values()].map((entry) => ({
    qty: String(entry.qty),
    name: entry.name,
    modifiers: [],
    note: null,
  }));

  return {
    station: header.station,
    folio: 'PRUEBA',
    destination: header.destination,
    waiter: header.waiter,
    time: header.now.toLocaleTimeString('es-MX', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }),
    lines,
  };
}
