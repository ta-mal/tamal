import { EscPosBuilder, PAPER_80MM, type PrinterProfile } from './builder';

export interface KitchenTicketLine {
  /** A decimal string, as it travels in the API ("2", "0.5"). */
  qty: string;
  name: string;
  modifiers: readonly string[];
  note: string | null;
}

/** What a station needs to cook: no prices, big letters. */
export interface KitchenTicket {
  /** The station the ticket is for: "Cocina", "Barra". */
  station: string;
  folio: string;
  /** "Mesa 4", "Para llevar"... Already worded for people. */
  destination: string;
  waiter: string | null;
  /** Already formatted in the location's time zone: "13:42". */
  time: string;
  lines: readonly KitchenTicketLine[];
}

export interface KitchenTicketOptions {
  profile?: PrinterProfile;
  /** Cut the paper at the end. Default true. */
  cut?: boolean;
  /** Also pulse the cash drawer. Default false: a kitchen printer has no drawer. */
  openDrawer?: boolean;
}

/** Renders a kitchen ticket ("comanda") to the bytes a thermal printer understands. */
export function renderKitchenTicket(
  ticket: KitchenTicket,
  options: KitchenTicketOptions = {},
): Uint8Array {
  const { profile = PAPER_80MM, cut = true, openDrawer = false } = options;
  const b = new EscPosBuilder(profile).init();

  b.align('center').bold(true).size(2, 2).line(ticket.station.toLocaleUpperCase('es-MX'));
  b.size(1, 2).line(ticket.destination).size(1, 1).bold(false);
  b.align('left').row(`Folio ${ticket.folio}`, ticket.time);
  if (ticket.waiter !== null) b.line(`Mesero: ${ticket.waiter}`);
  b.rule();

  for (const item of ticket.lines) {
    b.bold(true).size(1, 2).line(`${item.qty} x ${item.name}`).size(1, 1).bold(false);
    for (const modifier of item.modifiers) b.line(`   + ${modifier}`);
    if (item.note !== null && item.note.trim() !== '') {
      b.bold(true)
        .line(`   ** ${item.note.trim().toLocaleUpperCase('es-MX')} **`)
        .bold(false);
    }
  }

  b.rule().feed(3);
  if (cut) b.cut();
  if (openDrawer) b.drawerKick();
  return b.build();
}
