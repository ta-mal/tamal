import type { Order, Station } from '@tamal/api-client';
import { blank, center, row, rule, text, type Ticket, type TicketBlock } from '@tamal/escpos';
import { destinationOf, staffName, type TicketContext } from './context';
import { formatClock } from './format';
import { paper } from './strings';

/** TM-2089: what a table allergy taken off is called: allergen names, then typed words. */
export function correctionWords(clear: {
  allergens: readonly string[];
  others: readonly string[];
}): string[] {
  const names = clear.allergens.map((code) =>
    Object.hasOwn(paper.kitchen.allergen, code)
      ? ((paper.kitchen.allergen as Record<string, string>)[code] ?? code)
      : code,
  );
  return [...names, ...clear.others];
}

export interface AllergyClearTicketInput {
  order: Pick<Order, 'folio' | 'channel' | 'table_label' | 'name'>;
  station: Pick<Station, 'name'>;
  clear: { allergens: readonly string[]; others: readonly string[] };
  /** The manager who allowed it (staff id); null: nobody named. */
  authorizedBy: string | null;
  sentAt: string;
  context: TicketContext;
}

/**
 * TM-2089: the slip a station gets when a manager took a table's allergy off after Enviar: an
 * inverted CORRECCIÓN, the table, folio and time, what is no longer an allergy and who allowed it.
 */
export function allergyClearTicket(input: AllergyClearTicketInput): Ticket {
  const { order, station, context } = input;
  const destination = destinationOf(order);
  const words = correctionWords(input.clear).join(', ');
  const blocks: TicketBlock[] = [
    center(station.name.toLocaleUpperCase('es-MX'), { bold: true, size: 'big' }),
    center(paper.kitchen.correction, { bold: true, size: 'tall', invert: true }),
    center(destination, { bold: true, size: 'big' }),
    row(paper.folio(order.folio), formatClock(input.sentAt, context.location.timezone)),
    rule(),
    text(paper.kitchen.correctionNone(words.toLocaleUpperCase('es-MX')), {
      bold: true,
      size: 'tall',
    }),
  ];
  const who = staffName(context, input.authorizedBy);
  if (who !== null) blocks.push(text(paper.kitchen.correctionBy(who)));
  blocks.push(rule(), blank());
  return {
    kind: 'kitchen',
    title: paper.kitchen.correctionTitle(station.name, destination, order.folio),
    blocks,
    beep: true,
    copyLabel: paper.copy,
  };
}
