import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { lineOf, MINUTE, openOrderOf, T0_MS } from '../modules/pos/floor/orders.testing';
import { id } from './fixtures.testing';
import { kitchenTickets, type KitchenTicketView } from './kitchenDocs';
import { lateNoteAt, noteSeenIn, seenAfterTap, unseenNote, withoutOld } from './kitchenNote';

/**
 * TM-2156 (proposed, recommended default, waiter loop r132): a table note saved or changed after
 * Enviar shows on the open ticket as "Nota nueva" until the cook taps it or marks the ticket
 * Listo. Fixed clocks only.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);
const now = T0_MS + 20 * MINUTE;

let serial = 0;
const sent = (minutes: number, lineIds: string[]) =>
  ({
    id: id(8800 + (serial += 1)),
    kind: 'sent',
    at: at(minutes),
    by: COOK,
    data: { station_id: KITCHEN, line_ids: lineIds },
  }) as unknown as OrderEvent;

/** One dish sent at minute 5; the note, when given, with its own clock. */
function orderOf(note: string | null, noteMinute: number | null): Order {
  const lines = [lineOf(1, 'Gringa', 6500, { sent_at: at(5) })];
  const base = openOrderOf(1, { lines });
  const plain = {
    ...base,
    note,
    events: [
      sent(
        5,
        lines.map((l) => l.id),
      ),
    ],
  };
  return noteMinute === null
    ? plain
    : { ...plain, changed_at: { ...base.changed_at, note: at(noteMinute) } };
}
const tickets = (order: Order) => kitchenTickets([order], STATIONS, KITCHEN, now, STAFF);
function firstTicket(order: Order): KitchenTicketView {
  const [ticket] = tickets(order);
  if (ticket === undefined) throw new Error('no ticket');
  return ticket;
}

describe('a table note changed after Enviar (TM-2156)', () => {
  it('marks the open ticket with the instant the note changed', () => {
    const [ticket] = tickets(orderOf('Prisa', 12));
    expect(ticket?.noteNewAt).toBe(at(12));
  });

  it('does not mark a note saved before Enviar', () => {
    const [ticket] = tickets(orderOf('Silla para bebé', 2));
    expect(ticket?.noteNewAt).toBeNull();
  });

  it('does not mark a table with no note, or a note that was taken off after Enviar', () => {
    expect(tickets(orderOf(null, 12))[0]?.noteNewAt).toBeNull();
    expect(tickets(orderOf('   ', 12))[0]?.noteNewAt).toBeNull();
  });

  it('does not mark an order whose note has no clock', () => {
    expect(tickets(orderOf('Prisa', null))[0]?.noteNewAt).toBeNull();
  });
});

describe('the cook seeing the new note (TM-2156)', () => {
  const marked = firstTicket(orderOf('Prisa', 12));

  it('is unseen until the cook taps it, and stays seen', () => {
    expect(unseenNote(marked, {})).toBe(true);
    const seen = seenAfterTap({}, marked);
    expect(unseenNote(marked, seen)).toBe(false);
  });

  it('is unseen again when the note changes once more after it was seen', () => {
    const seen = seenAfterTap({}, marked);
    const again = firstTicket(orderOf('Prisa, Cumpleaños', 15));
    expect(unseenNote(again, seen)).toBe(true);
  });

  it('forgets a seen note only once its ticket is past the kitchen window, not when it leaves', () => {
    const seen = { [marked.key]: at(12), 'old:ticket': at(-13 * 60) };
    // A ticket marked Listo leaves the list; it can come back with "Deshacer", still seen.
    expect(withoutOld(seen, now, 12)).toEqual({ [marked.key]: at(12) });
    expect(unseenNote(marked, withoutOld(seen, now, 12))).toBe(false);
    expect(withoutOld({ [marked.key]: at(12) }, now, 12)).toEqual({ [marked.key]: at(12) });
  });

  it('marks nothing on a held take-out for a note saved while it was held', () => {
    const held = { ...orderOf('Prisa', 8), pickup_at: at(60) } as Order;
    // Sent at 5, released at 30 (its ticket's `sentAt`): a note at 8 predates what the cook sees.
    expect(lateNoteAt(held, at(30))).toBeNull();
    expect(lateNoteAt(held, at(5))).toBe(at(8));
  });

  it('reads what the device saved, and nothing odd', () => {
    expect(noteSeenIn('{"a":"2026-01-01T00:00:00.000Z"}')).toEqual({
      a: '2026-01-01T00:00:00.000Z',
    });
    expect(noteSeenIn('not json')).toEqual({});
    expect(noteSeenIn('[1,2]')).toEqual({});
    expect(noteSeenIn(null)).toEqual({});
  });
});
