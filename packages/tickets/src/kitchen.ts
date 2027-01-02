import type { Order, OrderLine, Station } from '@tamal/api-client';
import { blank, center, row, rule, text, type Ticket, type TicketBlock } from '@tamal/escpos';
import { destinationOf, reasonLabel, staffName, type TicketContext } from './context';
import { formatClock, formatLineQty } from './format';
import { paper } from './strings';
import { allergyWords, type TableAllergy, tableAllergyOf } from './tableAllergy';

/**
 * The ticket a station cooks from ("comanda"): no prices, big letters, and a mark nobody can
 * miss when it is an addition to a table already cooking or a cancellation of something sent.
 *
 * Which lines go to which station is not decided here: the caller (#166) groups the lines of
 * one "enviar" by station and asks for one ticket per station.
 */
export interface KitchenTicketInput {
  order: Order;
  station: Pick<Station, 'id' | 'name'>;
  /** The lines to prepare: the ones this "enviar" sends to this station. */
  lines: readonly OrderLine[];
  /**
   * Lines this station already received that were voided since: printed under "NO PREPARAR",
   * with the reason. A ticket with only these is a cancellation ticket.
   */
  voided?: readonly OrderLine[];
  /**
   * True when this station already got a ticket for this order. Left out, it is worked out
   * from the order: some other line of this station has a `sent_at`.
   */
  addition?: boolean;
  /** A copy sent because nobody knows whether the first came out: it says to prepare it (#1038). */
  firstMayBeMissing?: boolean;
  /**
   * #1597: the dish of `lines` is sent again with "Rehacer": the ticket opens with REHACER (not
   * ADICIÓN) and says what changes, why (words, not a code) and who asked. Its allergy and note
   * print as on the first ticket.
   */
  remake?: {
    change: string | null;
    reason: string | null;
    by: string | null;
    /** #1673: it replaces the dish's ticket still open in Cocina: "REEMPLAZA al anterior". */
    replaces?: boolean;
  };
  /** When the lines were sent (ISO): the time printed on the ticket. */
  sentAt: string;
  context: TicketContext;
  /** Menu item id to its short kitchen name (`MenuItem.short_name`). */
  shortNames?: Readonly<Record<string, string>>;
  /**
   * #1649: when the guest comes for a take-out ("13:40", on the location's clock). Left out: no
   * line. It prints as "RECOGE 13:40" under the header.
   */
  pickupClock?: string | null;
  /**
   * #1811: the dish was moved here from another station with "Pasar a…": the name of that
   * station ('' when unknown). The ticket opens with "PASÓ DE COCINA" in place of ADICIÓN.
   */
  movedFrom?: string;
}

function isAddition(input: KitchenTicketInput): boolean {
  if (input.addition !== undefined) return input.addition;
  const printing = new Set([...input.lines, ...(input.voided ?? [])].map((line) => line.id));
  return (input.order.lines ?? []).some(
    (line) =>
      line.station_id === input.station.id &&
      line.sent_at !== undefined &&
      line.sent_at !== null &&
      !printing.has(line.id),
  );
}

/**
 * "Cacahuate, Ajonjolí", "Leche, fresa" (#1775: "otra" names what the note says), or
 * "otra (ver nota)" when "otra" has no note; with the table's allergy too (#1775).
 */
function allergyOfLine(
  line: OrderLine,
  table: TableAllergy | null,
): { text: string; noteShown: boolean } | null {
  // A code a newer device wrote that this printer's app does not know prints as is.
  return allergyWords(line, table, {
    names: paper.kitchen.allergen,
    otherRead: paper.kitchen.allergyOther,
    andOther: paper.kitchen.allergyAndOther,
    unnamed: paper.kitchen.allergyUnnamed,
  });
}

function lineBlocks(
  input: KitchenTicketInput,
  line: OrderLine,
  voided: boolean,
  table: TableAllergy | null,
): TicketBlock[] {
  // The short name sold with the line (contract 03 section 5.6), else the menu's map, else the name.
  // TODO: #682 drop the `shortNames` fallback once no caller passes it (5.6 does not use it).
  const sold = line.short_name?.trim();
  const name =
    sold !== undefined && sold !== '' ? sold : (input.shortNames?.[line.menu_item_id] ?? line.name);
  // A hanging indent: a long name wraps under the name, not under the quantity.
  // A count reads "2 x Taco"; a weight reads "0.35 kg Carnitas" (#749).
  const shown = formatLineQty(line, input.context.weightItems);
  const qty = shown.endsWith(' kg') ? `${shown} ` : `${shown} x `;
  const blocks: TicketBlock[] = [
    row(qty + name, '', { bold: true, size: 'tall', indent: qty.length }),
  ];
  // #1930: a dish the menu does not have says so right under its name.
  if (input.context.offMenuItems?.has(line.menu_item_id) === true) {
    blocks.push(text(`   ${paper.kitchen.offMenu}`, { bold: true }));
  }
  for (const modifier of line.modifiers ?? []) {
    const times = modifier.qty !== undefined && modifier.qty > 1 ? `${modifier.qty} x ` : '';
    blocks.push(row(`   + ${times}${modifier.name}`, '', { indent: 2 }));
  }
  // #1547: the guest's allergy, inverted under the dish, before its note. #1775: "otra" prints
  // what the note says in the bar itself (the note is not repeated), and a table's allergy goes
  // under every dish of the table. A dish under "NO PREPARAR" is not cooked: no allergy there to
  // alarm anyone.
  const allergy = voided ? null : allergyOfLine(line, table);
  if (allergy !== null) {
    blocks.push(
      text(`   ${paper.kitchen.allergy(allergy.text).toLocaleUpperCase('es-MX')}`, {
        bold: true,
        invert: true,
      }),
    );
  }
  const note = line.note?.trim();
  if (note !== undefined && note !== '' && allergy?.noteShown !== true) {
    blocks.push(row(`   ** ${note.toLocaleUpperCase('es-MX')} **`, '', { bold: true, indent: 3 }));
  }
  if (line.seat !== undefined && line.seat !== null) {
    blocks.push(text(`   ${paper.kitchen.seat(line.seat)}`));
  }
  if (voided && line.void) {
    blocks.push(
      text(`   ${paper.kitchen.reason(reasonLabel(input.context, line.void.reason_code))}`),
    );
    if (line.void.was_prepared) blocks.push(text(`   ${paper.kitchen.wasPrepared}`));
    const who = staffName(input.context, line.void.by);
    if (who !== null) blocks.push(text(`   ${paper.kitchen.voidedBy(who)}`));
    const voidNote = line.void.note?.trim();
    if (voidNote !== undefined && voidNote !== '') {
      blocks.push(text(`   ${paper.kitchen.orderNote(voidNote)}`));
    }
  }
  return blocks;
}

/** #1597: under the remade dish, what changes in big letters, then why and who asked. */
function remakeBlocks(remake: NonNullable<KitchenTicketInput['remake']>): TicketBlock[] {
  const blocks: TicketBlock[] = [];
  const change = remake.change?.trim();
  if (change !== undefined && change !== '') {
    const words = paper.kitchen.remakeChange(change).toLocaleUpperCase('es-MX');
    blocks.push(row(`   ** ${words} **`, '', { bold: true, size: 'tall', indent: 3 }));
  }
  if (remake.reason !== null) blocks.push(text(`   ${paper.kitchen.remakeReason(remake.reason)}`));
  if (remake.by !== null) blocks.push(text(`   ${paper.kitchen.remakeBy(remake.by)}`));
  return blocks;
}

export function kitchenTicket(input: KitchenTicketInput): Ticket {
  const { order, station, context } = input;
  const voided = input.voided ?? [];
  const destination = destinationOf(order);
  const onlyVoids = input.lines.length === 0 && voided.length > 0;
  const waiter = staffName(context, order.assigned_to);
  // #1775: read once per ticket, not per dish.
  const table = tableAllergyOf(order);

  const blocks: TicketBlock[] = [
    center(station.name.toLocaleUpperCase('es-MX'), { bold: true, size: 'big' }),
  ];
  if (onlyVoids) {
    blocks.push(center(paper.kitchen.voidTitle, { bold: true, size: 'tall', invert: true }));
  } else if (input.remake !== undefined) {
    blocks.push(center(paper.kitchen.remake, { bold: true, size: 'tall', invert: true }));
    if (input.remake.replaces === true) {
      blocks.push(center(paper.kitchen.remakeReplaces, { bold: true }));
    }
  } else if (input.movedFrom !== undefined) {
    blocks.push(
      center(paper.kitchen.movedFrom(input.movedFrom), { bold: true, size: 'tall', invert: true }),
    );
  } else if (isAddition(input)) {
    blocks.push(center(paper.kitchen.addition, { bold: true, size: 'tall', invert: true }));
  }
  if (input.firstMayBeMissing === true) {
    blocks.push(center(paper.kitchen.firstMayBeMissing, { bold: true }));
  }
  // A slip that only says "NO PREPARAR" cooks nothing: the table's allergy is no alarm there.
  if (
    input.lines.some((line) => line.allergy != null) ||
    (table !== null && input.lines.length > 0)
  ) {
    blocks.push(center(paper.kitchen.allergyBanner, { bold: true, size: 'tall', invert: true }));
  }
  blocks.push(center(destination, { bold: true, size: 'big' }));
  // #1883 "Nota de mesa": the table's note right under the table, before anything else is read.
  // One run of text: a line break pushed by another client never prints a line of its own.
  const orderNote = order.note?.replace(/\s+/gu, ' ').trim();
  if (orderNote !== undefined && orderNote !== '') {
    blocks.push(
      text(paper.kitchen.tableNote(orderNote, order.channel === 'dine_in'), { bold: true }),
    );
  }
  blocks.push(row(paper.folio(order.folio), formatClock(input.sentAt, context.location.timezone)));
  if (input.pickupClock != null && input.pickupClock !== '') {
    blocks.push(center(paper.kitchen.pickup(input.pickupClock), { bold: true, size: 'tall' }));
  }
  const guests =
    order.guests !== undefined && order.guests !== null ? paper.guests(order.guests) : '';
  if (waiter !== null) blocks.push(row(paper.kitchen.waiter(waiter), guests));
  else if (guests !== '') blocks.push(row('', guests));
  blocks.push(rule());

  for (const line of input.lines) blocks.push(...lineBlocks(input, line, false, table));
  if (input.remake !== undefined) blocks.push(...remakeBlocks(input.remake));

  if (voided.length > 0) {
    if (input.lines.length > 0) blocks.push(rule());
    blocks.push(center(paper.kitchen.voidSection, { bold: true, size: 'tall', invert: true }));
    for (const line of voided) blocks.push(...lineBlocks(input, line, true, table));
  }

  blocks.push(rule(), blank());
  return {
    kind: 'kitchen',
    title: paper.kitchen.title(station.name, destination, order.folio),
    blocks,
    beep: true,
    copyLabel: paper.copy,
  };
}
