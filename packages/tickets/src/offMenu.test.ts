import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { billTicket, kitchenTicket, type TicketContext } from './index';
import { SAMPLE_CONTEXT, SAMPLE_KITCHEN, SAMPLE_OPEN_ORDER } from './samples';

/**
 * #1930 (proposed, "platillo-libre"): a dish that is not on the menu says so on the kitchen
 * ticket and on the bill, so the cook and the guest see why the name is not the menu's.
 */

const asText = (ticket: Parameters<typeof composeTicket>[0]) =>
  ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');

const lines = (SAMPLE_OPEN_ORDER.lines ?? []).filter(
  (line) => line.station_id === SAMPLE_KITCHEN.id,
);
const dish = lines[0];
if (dish === undefined) throw new Error('no sample line');

const withOffMenu: TicketContext = {
  ...SAMPLE_CONTEXT,
  offMenuItems: new Set([dish.menu_item_id]),
};

const kitchen = (context: TicketContext) =>
  asText(
    kitchenTicket({
      order: { ...SAMPLE_OPEN_ORDER, lines },
      station: SAMPLE_KITCHEN,
      lines,
      addition: false,
      sentAt: '2026-12-01T13:25:00-06:00',
      context,
    }),
  );

const bill = (context: TicketContext) =>
  asText(
    billTicket({
      order: { ...SAMPLE_OPEN_ORDER, lines },
      printedAt: '2026-12-01T14:10:00-06:00',
      context,
    }),
  );

describe('a dish not on the menu on paper (#1930)', () => {
  it('is marked "FUERA DE MENÚ" under its name on the kitchen ticket', () => {
    const out = kitchen(withOffMenu);
    expect(out).toMatch(/FUERA DE MEN./);
    expect(out.indexOf(dish.name)).toBeLessThan(out.search(/FUERA DE MEN./));
  });

  it('is marked "Fuera de menú" on the bill, under its line', () => {
    expect(bill(withOffMenu)).toMatch(/Fuera de men./);
  });

  it('marks nothing on a dish of the menu', () => {
    expect(kitchen(SAMPLE_CONTEXT)).not.toMatch(/FUERA DE MEN./);
    expect(bill(SAMPLE_CONTEXT)).not.toMatch(/Fuera de men./i);
  });
});
